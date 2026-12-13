/**
 * Delete and retention (M1-09) against an in-memory stand-in for Supabase:
 * a tiny PostgREST query builder over an array of rows, scrub_generations()
 * mirroring the SQL in supabase/migrations/20261204000100, and a Storage
 * bucket that records removals. The SQL function itself is exercised only
 * when the migration is applied to a real project.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { LIMITS } from '@styleme/shared';

interface Row {
  id: string;
  user_id: string;
  mode: 'preset' | 'custom' | 'reference';
  style_name: string;
  custom_prompt: string | null;
  result_url: string | null;
  result_path: string | null;
  created_at: string;
  deleted_at: string | null;
}

type Filter = (row: Row) => boolean;

const db = vi.hoisted(() => {
  const state = {
    rows: [] as Row[],
    events: [] as { user_id: string | null; name: string; created_at: string }[],
    storageObjects: new Set<string>(),
    removeError: null as Error | null,
    removeCalls: [] as string[][],
  };

  class Query implements PromiseLike<{ data: unknown; error: null }> {
    private filters: Filter[] = [];
    private sort: ((a: Row, b: Row) => number) | null = null;
    private max = Infinity;
    select(): this {
      return this;
    }
    eq(col: keyof Row, value: unknown): this {
      this.filters.push((r) => r[col] === value);
      return this;
    }
    is(col: keyof Row, value: null): this {
      this.filters.push((r) => r[col] === value);
      return this;
    }
    not(col: keyof Row, op: 'is', value: null): this {
      this.filters.push((r) => r[col] !== value);
      return this;
    }
    lt(col: keyof Row, value: string): this {
      this.filters.push((r) => (r[col] as string) < value);
      return this;
    }
    order(col: keyof Row, { ascending }: { ascending: boolean }): this {
      this.sort = (a, b) => ((a[col] as string) < (b[col] as string) ? -1 : 1) * (ascending ? 1 : -1);
      return this;
    }
    limit(n: number): this {
      this.max = n;
      return this;
    }
    private run(): Row[] {
      let out = state.rows.filter((r) => this.filters.every((f) => f(r)));
      if (this.sort) out = [...out].sort(this.sort);
      return out.slice(0, this.max).map((r) => ({ ...r }));
    }
    maybeSingle(): Promise<{ data: Row | null; error: null }> {
      return Promise.resolve({ data: this.run()[0] ?? null, error: null });
    }
    then<A, B>(
      onFulfilled?: ((v: { data: unknown; error: null }) => A | PromiseLike<A>) | null,
      onRejected?: ((e: unknown) => B | PromiseLike<B>) | null,
    ): PromiseLike<A | B> {
      return Promise.resolve({ data: this.run(), error: null }).then(onFulfilled, onRejected);
    }
  }

  /** public.events: only delete().eq()/lt() are used by the code under test. */
  const eventsTable = () => {
    const filters: ((r: (typeof state.events)[number]) => boolean)[] = [];
    const q = {
      delete: () => q,
      eq: (col: 'user_id', value: string) => (filters.push((r) => r[col] === value), q),
      lt: (col: 'created_at', value: string) => (filters.push((r) => r[col] < value), q),
      then: <A,>(onFulfilled: (v: { error: null }) => A) => {
        state.events = state.events.filter((r) => !filters.every((f) => f(r)));
        return Promise.resolve({ error: null }).then(onFulfilled);
      },
    };
    return q;
  };

  const admin = {
    from: (table: string) => (table === 'events' ? eventsTable() : new Query()),
    rpc: async (fn: string, { p_ids }: { p_ids: string[] }) => {
      if (fn !== 'scrub_generations') throw new Error(`unexpected rpc ${fn}`);
      let n = 0;
      for (const r of state.rows) {
        if (!p_ids.includes(r.id)) continue;
        r.result_url = null;
        r.result_path = null;
        r.custom_prompt = null;
        if (r.mode === 'custom') r.style_name = '';
        r.deleted_at ??= new Date().toISOString();
        n += 1;
      }
      return { data: n, error: null };
    },
    storage: {
      from: () => ({
        remove: async (paths: string[]) => {
          state.removeCalls.push(paths);
          if (state.removeError) return { data: null, error: state.removeError };
          for (const p of paths) state.storageObjects.delete(p);
          return { data: [], error: null };
        },
      }),
    },
  };

  return { state, admin };
});

const stubs = vi.hoisted(() => ({
  redis: { get: vi.fn(), set: vi.fn(), incr: vi.fn(), expire: vi.fn(), ttl: vi.fn(), del: vi.fn() },
}));

vi.mock('../src/env', async () => ({
  imageModel: (await import('../src/lib/image-models')).IMAGE_MODELS[0],
  env: { REPLICATE_API_TOKEN: 'stub', FRONTEND_URL: 'http://localhost:3000' },
  hasSupabase: false,
  hasUpstash: false,
  isProd: false,
  isReplicateMock: false,
}));
vi.mock('../src/logger', async () => {
  const { default: pino } = await import('pino');
  return { logger: pino({ level: 'silent' }) };
});
vi.mock('../src/lib/supabase', () => ({ supabaseAdmin: db.admin, supabasePublic: null }));
vi.mock('../src/lib/redis', () => ({ redis: stubs.redis }));

import { createApp } from '../src/app';
import {
  DELETE_BATCH_SIZE,
  deleteAllGenerations,
  deleteGeneration,
  eraseGenerationsCreatedBefore,
} from '../src/db/generations';
import { retentionCutoff, runRetentionSweep } from '../src/lib/retention';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-04T12:00:00Z');
let seq = 0;

/** A stored, live row (object present in Storage). */
function addRow(overrides: Partial<Row> = {}): Row {
  seq += 1;
  const id = `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
  const userId = overrides.user_id ?? 'user-a';
  const row: Row = {
    id,
    user_id: userId,
    mode: 'custom',
    style_name: 'my secret prompt',
    custom_prompt: 'my secret prompt',
    result_url: `https://replicate.test/${id}`,
    result_path: `${userId}/${id}.jpg`,
    created_at: new Date(NOW - 60_000 - seq).toISOString(),
    deleted_at: null,
    ...overrides,
  };
  db.state.rows.push(row);
  if (row.result_path) db.state.storageObjects.add(row.result_path);
  return row;
}

const find = (id: string): Row => db.state.rows.find((r) => r.id === id)!;

/** Row content is gone, billing stub kept. */
function expectErased(row: Row): void {
  const r = find(row.id);
  expect(r).toMatchObject({ result_url: null, result_path: null, custom_prompt: null, style_name: '' });
  expect(r.deleted_at).not.toBeNull();
  expect(r.created_at).toBe(row.created_at);
  if (row.result_path) expect(db.state.storageObjects.has(row.result_path)).toBe(false);
}

function expectUntouched(row: Row): void {
  expect(find(row.id)).toEqual(row);
  if (row.result_path) expect(db.state.storageObjects.has(row.result_path)).toBe(true);
}

beforeEach(() => {
  db.state.rows = [];
  db.state.events = [];
  db.state.storageObjects.clear();
  db.state.removeError = null;
  db.state.removeCalls = [];
});

describe('deleteGeneration', () => {
  it('removes the image and erases the row content, keeping a billing stub', async () => {
    const row = addRow();

    await expect(deleteGeneration('user-a', row.id)).resolves.toBe(true);

    expectErased(row);
  });

  it('keeps preset labels (not user content) on the stub', async () => {
    const row = addRow({ mode: 'preset', style_name: 'Classic Bob', custom_prompt: null });

    await deleteGeneration('user-a', row.id);

    expect(find(row.id).style_name).toBe('Classic Bob');
  });

  it("returns false for another user's row and leaves it alone", async () => {
    const row = addRow({ user_id: 'user-b' });

    await expect(deleteGeneration('user-a', row.id)).resolves.toBe(false);

    expectUntouched(row);
  });

  it('returns false for an already deleted row', async () => {
    const row = addRow({ deleted_at: new Date(NOW).toISOString() });

    await expect(deleteGeneration('user-a', row.id)).resolves.toBe(false);
  });

  it('erases a legacy row that has no stored object', async () => {
    const row = addRow({ result_path: null });

    await expect(deleteGeneration('user-a', row.id)).resolves.toBe(true);

    expectErased(row);
    expect(db.state.removeCalls).toEqual([]);
  });

  it('throws, and keeps the path on the row, when Storage cannot remove the object', async () => {
    const row = addRow();
    db.state.removeError = new Error('storage down');

    await expect(deleteGeneration('user-a', row.id)).rejects.toThrow('Storage remove failed');

    expectUntouched(row);
  });
});

describe('deleteAllGenerations', () => {
  it("erases every row of the user's that still holds content, across batches", async () => {
    const mine = Array.from({ length: DELETE_BATCH_SIZE + 5 }, () => addRow());
    const oldSoftDeleted = addRow({ deleted_at: new Date(NOW - DAY).toISOString() });
    const theirs = addRow({ user_id: 'user-b' });

    await expect(deleteAllGenerations('user-a')).resolves.toBe(mine.length + 1);

    for (const row of [...mine, oldSoftDeleted]) expectErased(row);
    expectUntouched(theirs);
    expect(db.state.removeCalls).toHaveLength(2);
  });

  it('returns 0 when there is nothing left to erase', async () => {
    await expect(deleteAllGenerations('user-a')).resolves.toBe(0);
  });
});

describe('retention', () => {
  it(`uses a ${LIMITS.RESULT_RETENTION_DAYS}-day cutoff`, () => {
    expect(retentionCutoff(NOW).toISOString()).toBe(
      new Date(NOW - LIMITS.RESULT_RETENTION_DAYS * DAY).toISOString(),
    );
  });

  it('erases only rows older than the cutoff, oldest first, up to the limit', async () => {
    const old = (days: number): Row => addRow({ created_at: new Date(NOW - days * DAY).toISOString() });
    const oldest = old(90);
    const older = old(45);
    const justExpired = old(LIMITS.RESULT_RETENTION_DAYS + 0.01);
    const fresh = old(LIMITS.RESULT_RETENTION_DAYS - 1);

    await expect(eraseGenerationsCreatedBefore(retentionCutoff(NOW), 2)).resolves.toBe(2);
    expectErased(oldest);
    expectErased(older);
    expectUntouched(justExpired);

    await expect(runRetentionSweep(NOW)).resolves.toBe(1);
    expectErased(justExpired);
    expectUntouched(fresh);
  });

  it(`deletes events older than ${LIMITS.EVENT_RETENTION_DAYS} days`, async () => {
    const at = (days: number): string => new Date(NOW - days * DAY).toISOString();
    db.state.events = [
      { user_id: 'user-a', name: 'visit', created_at: at(LIMITS.EVENT_RETENTION_DAYS + 1) },
      { user_id: 'user-a', name: 'upload', created_at: at(LIMITS.EVENT_RETENTION_DAYS - 1) },
    ];

    await runRetentionSweep(NOW);

    expect(db.state.events.map((e) => e.name)).toEqual(['upload']);
  });

  it('resolves (does not reject) when a sweep fails', async () => {
    addRow({ created_at: new Date(NOW - 60 * DAY).toISOString() });
    db.state.removeError = new Error('storage down');

    await expect(runRetentionSweep(NOW)).resolves.toBe(0);
  });
});

describe('DELETE routes', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = createApp().listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });
  beforeEach(() => {
    stubs.redis.incr.mockResolvedValue(1);
    stubs.redis.expire.mockResolvedValue(1);
    stubs.redis.ttl.mockResolvedValue(60);
  });

  /** In dev mode the API derives a deterministic user id per IP + UA. */
  const whoAmI = async (): Promise<string> => {
    const { requireAuth } = await import('../src/middleware/auth');
    const req = { ip: '127.0.0.1', header: (n: string) => (n === 'user-agent' ? 'node' : undefined) };
    let id = '';
    requireAuth(req as never, {} as never, () => {
      id = (req as unknown as { user: { id: string } }).user.id;
    });
    return id;
  };

  const del = (path: string): Promise<globalThis.Response> =>
    fetch(`${baseUrl}${path}`, {
      method: 'DELETE',
      headers: { 'user-agent': 'node' },
      signal: AbortSignal.timeout(5_000),
    });

  it('DELETE /api/generations erases all of the caller’s results and events', async () => {
    const me = await whoAmI();
    const rows = [addRow({ user_id: me }), addRow({ user_id: me })];
    const other = addRow({ user_id: 'user-b' });

    db.state.events = [
      { user_id: me, name: 'visit', created_at: new Date(NOW).toISOString() },
      { user_id: 'user-b', name: 'visit', created_at: new Date(NOW).toISOString() },
    ];

    const res = await del('/api/generations');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: { deleted: 2 } });
    rows.forEach(expectErased);
    expectUntouched(other);
    expect(db.state.events.map((e) => e.user_id)).toEqual(['user-b']);
  });

  it('DELETE /api/generations/:id answers 404 for a row that is not the caller’s', async () => {
    const other = addRow({ user_id: 'user-b' });

    const res = await del(`/api/generations/${other.id}`);

    expect(res.status).toBe(404);
    expectUntouched(other);
  });
});

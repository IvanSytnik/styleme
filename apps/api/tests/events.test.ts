/**
 * Product events (M1-11, ADR-019): POST /api/events accepts only the four
 * client event shapes, and the transform records its own funnel events.
 * Supabase is a stub that records inserts into public.events.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const stubs = vi.hoisted(() => ({
  inserts: [] as Record<string, unknown>[],
  insertError: null as Error | null,
  balance: { freeRemaining: 3, freeDaily: 3, rewarded: 0, freeResetInSeconds: 3600, adsWatchedToday: 0, adsDailyCap: 10 },
  replicateRun: vi.fn(),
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
vi.mock('../src/lib/supabase', () => ({
  supabaseAdmin: {
    from: (table: string) => ({
      insert: async (row: Record<string, unknown>) => {
        if (stubs.insertError) return { error: stubs.insertError };
        stubs.inserts.push({ table, ...row });
        return { error: null };
      },
    }),
  },
  supabasePublic: null,
}));
vi.mock('../src/lib/redis', () => ({
  redis: { get: vi.fn(), set: vi.fn(), incr: vi.fn(async () => 1), expire: vi.fn(), ttl: vi.fn(async () => 60), del: vi.fn() },
}));
vi.mock('../src/lib/quota', () => ({
  getBalance: vi.fn(async () => stubs.balance),
  reserveCredit: vi.fn(async () =>
    stubs.balance.freeRemaining + stubs.balance.rewarded > 0
      ? { ok: true, reservation: { source: 'free', key: 'k' }, balance: { ...stubs.balance, freeRemaining: 2 } }
      : { ok: false, balance: stubs.balance },
  ),
  refundCredit: vi.fn(async () => undefined),
}));
vi.mock('../src/lib/result-storage', () => ({
  persistResult: vi.fn(async () => null),
  signResultPaths: vi.fn(async () => new Map()),
}));
vi.mock('../src/db/generations', () => ({
  insertGeneration: vi.fn(async () => undefined),
  listGenerations: vi.fn(),
  deleteGeneration: vi.fn(),
  deleteAllGenerations: vi.fn(),
}));
vi.mock('replicate', () => ({
  default: class {
    run = stubs.replicateRun;
  },
}));

import { createApp } from '../src/app';

let server: Server;
let baseUrl: string;
let jpeg: Buffer;

beforeAll(async () => {
  jpeg = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#806040' } }).jpeg().toBuffer();
  await new Promise<void>((resolve) => {
    server = createApp().listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  stubs.inserts = [];
  stubs.insertError = null;
  stubs.balance = { ...stubs.balance, freeRemaining: 3, rewarded: 0 };
  stubs.replicateRun.mockReset();
  stubs.replicateRun.mockResolvedValue('https://replicate.delivery/out.png');
});

const postEvent = (body: unknown): Promise<globalThis.Response> =>
  fetch(`${baseUrl}/api/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5_000),
  });

const names = (): unknown[] => stubs.inserts.map((row) => row.name);

describe('POST /api/events', () => {
  it('stores a valid client event with ref, locale and its fixed props', async () => {
    const res = await postEvent({ name: 'upload', source: 'camera', ref: 'TikTok', locale: 'de' });

    expect(res.status).toBe(202);
    await vi.waitFor(() => expect(stubs.inserts).toHaveLength(1));
    expect(stubs.inserts[0]).toMatchObject({
      table: 'events',
      name: 'upload',
      ref: 'tiktok',
      locale: 'de',
      props: { source: 'camera' },
    });
    expect(stubs.inserts[0]!.user_id).toEqual(expect.any(String));
  });

  it.each([
    ['a server-only event', { name: 'generate_ok' }],
    ['an unknown event', { name: 'purchase' }],
    ['an extra prop', { name: 'visit', email: 'x@example.com' }],
    ['a missing required prop', { name: 'download' }],
    ['a bad prop value', { name: 'share', from: 'elsewhere' }],
    ['a malformed ref', { name: 'visit', ref: 'not a ref!' }],
  ])('rejects %s with 400 and stores nothing', async (_label, body) => {
    const res = await postEvent(body);

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('VALIDATION_FAILED');
    expect(stubs.inserts).toEqual([]);
  });

  it('still answers 202 when the insert fails', async () => {
    stubs.insertError = new Error('relation "events" does not exist');

    const res = await postEvent({ name: 'visit' });

    expect(res.status).toBe(202);
  });
});

describe('transform events', () => {
  const transform = (image: Buffer = jpeg): Promise<globalThis.Response> => {
    const fd = new FormData();
    fd.append('image', new Blob([image], { type: 'image/jpeg' }), 'face.jpg');
    fd.append('styleId', '1');
    return fetch(`${baseUrl}/api/transform`, { method: 'POST', body: fd, signal: AbortSignal.timeout(5_000) });
  };

  it('records generate_start then generate_ok with mode, timing and storage', async () => {
    expect((await transform()).status).toBe(200);

    await vi.waitFor(() => expect(names()).toEqual(['generate_start', 'generate_ok']));
    expect(stubs.inserts[1]!.props).toEqual({ mode: 'preset', ms: expect.any(Number), stored: false });
  });

  it('records quota_hit, and no generation, when credits are gone', async () => {
    stubs.balance = { ...stubs.balance, freeRemaining: 0, rewarded: 0 };

    expect((await transform()).status).toBe(403);

    await vi.waitFor(() => expect(names()).toEqual(['quota_hit']));
    expect(stubs.inserts[0]!.props).toEqual({ mode: 'preset', scope: 'user' });
  });

  it('records generate_fail with the error code', async () => {
    expect((await transform(Buffer.from('not an image'))).status).toBe(400);

    await vi.waitFor(() => expect(names()).toEqual(['generate_start', 'generate_fail']));
    expect(stubs.inserts[1]!.props).toEqual({ mode: 'preset', code: 'INVALID_IMAGE' });
  });
});

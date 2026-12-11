/**
 * M2-06 (FEAT-08, UX-04): transform request ids, through the real HTTP stack.
 *
 * Same harness as caps.test.ts: real InMemoryRedis, stubbed env, Replicate,
 * Storage and the generations table; auth on the dev-user fallback, where a
 * distinct User-Agent is a distinct anonymous user.
 */
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ERROR_CODES, QUOTA, type Generation } from '@styleme/shared';

const stubs = vi.hoisted(() => ({
  env: {
    REPLICATE_API_TOKEN: 'stub',
    FRONTEND_URL: 'http://localhost:3000',
    TRANSFORM_PER_IP_PER_DAY: 1000,
    TRANSFORM_GLOBAL_PER_DAY: 1000,
    TRUST_PROXY_HOPS: 1,
  },
  redis: null as unknown as import('../src/lib/redis').RedisLike,
  replicateRun: vi.fn(),
  insertGeneration: vi.fn(),
  getGeneration: vi.fn(),
}));

vi.mock('../src/env', async () => ({
  imageModel: (await import('../src/lib/image-models')).IMAGE_MODELS[0],
  env: stubs.env,
  hasSupabase: false,
  hasUpstash: false,
  isProd: false,
  isReplicateMock: false,
  redisKeyPrefix: '',
  adsEnabled: false,
}));
vi.mock('../src/logger', async () => {
  const { default: pino } = await import('pino');
  return { logger: pino({ level: 'silent' }) };
});
vi.mock('../src/lib/redis', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/lib/redis')>();
  stubs.redis = new real.InMemoryRedis();
  return { ...real, redis: stubs.redis };
});
vi.mock('../src/db/generations', () => ({
  insertGeneration: stubs.insertGeneration,
  getGeneration: stubs.getGeneration,
  listGenerations: vi.fn(),
  deleteGeneration: vi.fn(),
  deleteAllGenerations: vi.fn(),
}));
vi.mock('../src/lib/result-storage', () => ({
  persistResult: vi.fn(async () => null),
  signResultPaths: vi.fn(async () => new Map()),
}));
vi.mock('../src/db/events', () => ({ recordEvent: vi.fn(async () => true) }));
vi.mock('replicate', () => ({
  default: class {
    run = stubs.replicateRun;
  },
}));

import { createApp } from '../src/app';
import { InMemoryRedis } from '../src/lib/redis';
import { createTransformRequests, parseRequestState } from '../src/lib/transform-requests';

let server: Server;
let baseUrl: string;
let jpeg: Buffer;
let user: string;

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
  user = `txreq-test/${randomUUID()}`;
  stubs.replicateRun.mockReset();
  stubs.replicateRun.mockResolvedValue('https://replicate.delivery/out.png');
  stubs.insertGeneration.mockReset();
  stubs.getGeneration.mockReset();
  stubs.getGeneration.mockResolvedValue(null);
});

const headers = (): Record<string, string> => ({ 'user-agent': user, 'x-forwarded-for': '198.51.100.7' });

const transform = (requestId?: string): Promise<globalThis.Response> => {
  const fd = new FormData();
  fd.append('image', new Blob([jpeg], { type: 'image/jpeg' }), 'face.jpg');
  fd.append('styleId', '1');
  if (requestId !== undefined) fd.append('requestId', requestId);
  return fetch(`${baseUrl}/api/transform`, { method: 'POST', body: fd, headers: headers() });
};

const status = (id: string): Promise<globalThis.Response> =>
  fetch(`${baseUrl}/api/transform/status/${id}`, { headers: headers() });

const freeRemaining = async (): Promise<number> => {
  const res = await fetch(`${baseUrl}/api/billing/balance`, { headers: headers() });
  return (await res.json()).data.freeRemaining;
};

describe('transform request ids', () => {
  it('uses the request id as the generation id', async () => {
    const id = randomUUID();

    const res = await transform(id);

    expect(res.status).toBe(200);
    expect((await res.json()).data.generationId).toBe(id);
    expect(stubs.insertGeneration).toHaveBeenCalledWith(expect.objectContaining({ id }));
  });

  it('refuses a repeat of the same id: one upstream call, one credit (UX-04)', async () => {
    const id = randomUUID();

    const [a, b] = await Promise.all([transform(id), transform(id)]);

    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const refused = a.status === 409 ? a : b;
    expect((await refused.json()).error.code).toBe(ERROR_CODES.DUPLICATE_REQUEST);
    expect(stubs.replicateRun).toHaveBeenCalledTimes(1);
    expect(await freeRemaining()).toBe(QUOTA.FREE_DAILY - 1);
  });

  it('still works without an id (older clients)', async () => {
    const res = await transform();

    expect(res.status).toBe(200);
    expect((await res.json()).data.generationId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('rejects an id that is not a uuid', async () => {
    const res = await transform('not-a-uuid');

    expect(res.status).toBe(400);
    expect(stubs.replicateRun).not.toHaveBeenCalled();
  });
});

describe('GET /api/transform/status/:id', () => {
  it('answers pending while the transform runs, then done with the generation', async () => {
    const id = randomUUID();
    let finishUpstream!: (url: string) => void;
    stubs.replicateRun.mockReturnValueOnce(new Promise((resolve) => (finishUpstream = resolve)));

    const running = transform(id);
    await vi.waitFor(() => expect(stubs.replicateRun).toHaveBeenCalled());

    const pending = await status(id);
    expect(pending.status).toBe(200);
    expect((await pending.json()).data).toEqual({ state: 'pending' });

    finishUpstream('https://replicate.delivery/out.png');
    expect((await running).status).toBe(200);

    const generation = { id, mode: 'preset', styleId: 1 } as Generation;
    stubs.getGeneration.mockResolvedValueOnce(generation);
    const done = await status(id);
    expect((await done.json()).data).toEqual({ state: 'done', generation });
    expect(stubs.getGeneration).toHaveBeenCalledWith(expect.any(String), id);
  });

  it('answers failed with the code the transform answered with', async () => {
    const id = randomUUID();
    stubs.replicateRun.mockRejectedValueOnce(new Error('stub: upstream down'));

    expect((await transform(id)).status).toBe(502);

    const res = await status(id);
    expect((await res.json()).data).toEqual({ state: 'failed', code: ERROR_CODES.UPSTREAM_FAILED });
  });

  it('a refused repeat leaves the first request’s outcome alone', async () => {
    const id = randomUUID();
    await transform(id);
    expect((await transform(id)).status).toBe(409);

    stubs.getGeneration.mockResolvedValueOnce({ id } as Generation);
    expect((await (await status(id)).json()).data.state).toBe('done');
  });

  it('answers 404 for an id it never saw, and for another user’s id', async () => {
    const id = randomUUID();
    await transform(id);

    user = `txreq-test/${randomUUID()}`;
    const foreign = await status(id);
    const unknown = await status(randomUUID());

    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect((await unknown.json()).error.code).toBe(ERROR_CODES.NOT_FOUND);
  });

  it('answers 404 when the transform finished but its row is missing', async () => {
    const id = randomUUID();
    await transform(id);

    expect((await status(id)).status).toBe(404);
  });

  it('rejects a malformed id', async () => {
    expect((await status('nope')).status).toBe(400);
  });
});

describe('createTransformRequests', () => {
  it('claims an id once, then records and reads its outcome', async () => {
    const svc = createTransformRequests(new InMemoryRedis(), 60);

    expect(await svc.read('u', 'r')).toBeNull();
    expect(await svc.claim('u', 'r')).toBe(true);
    expect(await svc.claim('u', 'r')).toBe(false);
    expect(await svc.claim('other', 'r')).toBe(true);
    expect(await svc.read('u', 'r')).toEqual({ state: 'pending' });

    await svc.finish('u', 'r', { ok: false, code: ERROR_CODES.QUOTA_EXCEEDED });
    expect(await svc.read('u', 'r')).toEqual({ state: 'failed', code: ERROR_CODES.QUOTA_EXCEEDED });
    // Finished is still claimed: the id can't be reused within the TTL.
    expect(await svc.claim('u', 'r')).toBe(false);
  });

  it('reads unknown values as absent and unknown codes as INTERNAL_ERROR', () => {
    expect(parseRequestState(null)).toBeNull();
    expect(parseRequestState(42)).toBeNull();
    expect(parseRequestState('weird')).toBeNull();
    expect(parseRequestState('failed:NOPE')).toEqual({ state: 'failed', code: ERROR_CODES.INTERNAL_ERROR });
    expect(parseRequestState('done')).toEqual({ state: 'done' });
  });
});

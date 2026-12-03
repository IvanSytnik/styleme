/**
 * M1-04: bad input and stalled upstreams end in a stable 4xx/5xx envelope,
 * never a bare 500 or a request that hangs.
 *
 * Same harness as redis-failure.test.ts: env, Redis, DB and Replicate are
 * stubbed; the only sockets are loopback ones to the Express app under test.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ERROR_CODES, LIMITS } from '@styleme/shared';

const stubs = vi.hoisted(() => ({
  env: {
    REPLICATE_API_TOKEN: 'stub',
    FRONTEND_URL: 'http://localhost:3000',
    SUPABASE_URL: undefined as string | undefined,
    SUPABASE_JWT_SECRET: undefined as string | undefined,
  },
  redis: {
    get: vi.fn(),
    set: vi.fn(),
    incr: vi.fn(),
    expire: vi.fn(),
    ttl: vi.fn(),
    del: vi.fn(),
  },
  replicateRun: vi.fn(),
  insertGeneration: vi.fn(),
}));

vi.mock('../src/env', () => ({
  env: stubs.env,
  hasSupabase: false,
  hasUpstash: false,
  isProd: false,
  isReplicateMock: false,
}));
vi.mock('../src/logger', async () => {
  const { default: pino } = await import('pino');
  return { logger: pino({ level: 'silent' }) };
});
vi.mock('../src/lib/redis', () => ({ redis: stubs.redis }));
vi.mock('../src/db/generations', () => ({
  insertGeneration: stubs.insertGeneration,
  listGenerations: vi.fn(),
  softDeleteGeneration: vi.fn(),
}));
vi.mock('replicate', () => ({
  default: class {
    run = stubs.replicateRun;
  },
}));

import { createApp } from '../src/app';

const REQUEST_TIMEOUT_MS = 5_000;

let server: Server;
let baseUrl: string;

const post = (path: string, init: RequestInit): Promise<globalThis.Response> =>
  fetch(`${baseUrl}${path}`, {
    method: 'POST',
    ...init,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

const postJson = (path: string, body: string): Promise<globalThis.Response> =>
  post(path, { headers: { 'content-type': 'application/json' }, body });

/** Rate limits pass, quota has free credits left. */
const healthyRedis = (): void => {
  stubs.redis.incr.mockResolvedValue(1);
  stubs.redis.expire.mockResolvedValue(1);
  stubs.redis.ttl.mockResolvedValue(60);
  stubs.redis.get.mockResolvedValue(null);
  stubs.redis.set.mockResolvedValue('OK');
  stubs.redis.del.mockResolvedValue(1);
};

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
  vi.resetAllMocks();
  healthyRedis();
  stubs.insertGeneration.mockResolvedValue('gen-1');
});

describe('JSON body errors (SEC-06)', () => {
  it('answers malformed JSON with 400 VALIDATION_FAILED', async () => {
    const res = await postJson('/api/billing/grant-reward', '{"nonce":');

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      success: false,
      error: { code: ERROR_CODES.VALIDATION_FAILED, message: 'Malformed request body' },
    });
  });

  it('answers an oversized JSON body with 413', async () => {
    const big = JSON.stringify({ nonce: 'x'.repeat(LIMITS.MAX_JSON_BODY_BYTES + 1) });

    const res = await postJson('/api/billing/grant-reward', big);

    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({
      success: false,
      error: { code: ERROR_CODES.VALIDATION_FAILED },
    });
  });

  it('answers an unsupported charset with a 4xx, not a 500', async () => {
    const res = await post('/api/billing/grant-reward', {
      headers: { 'content-type': 'application/json; charset=klingon' },
      body: '{}',
    });

    expect(res.status).toBe(415);
    expect(await res.json()).toMatchObject({ error: { code: ERROR_CODES.VALIDATION_FAILED } });
  });
});

describe('unknown route', () => {
  it('answers 404 with the NOT_FOUND code from ERROR_CODES', async () => {
    const res = await post('/api/nope', {});

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: ERROR_CODES.NOT_FOUND } });
  });
});

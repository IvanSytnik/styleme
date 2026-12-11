/**
 * M1-05 (ADR-020): spend caps through the real HTTP stack.
 *
 * Redis is a real InMemoryRedis (the atomic counters are the point), env is a
 * stub with a per-network cap of 4 and a global cap of 6 (reset before each
 * test), and Replicate is a stub. Auth runs on the
 * dev-user fallback (no Supabase), whose id derives from IP + User-Agent, so
 * a distinct User-Agent is a distinct anonymous user on the same network.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ERROR_CODES, QUOTA } from '@styleme/shared';

const IP_CAP = 4;
const GLOBAL_CAP = 6;

const stubs = vi.hoisted(() => ({
  env: {
    REPLICATE_API_TOKEN: 'stub',
    FRONTEND_URL: 'http://localhost:3000',
    TRANSFORM_PER_IP_PER_DAY: 4,
    TRANSFORM_GLOBAL_PER_DAY: 6,
    TRUST_PROXY_HOPS: 1,
  },
  adsEnabled: true,
  redis: null as unknown as import('../src/lib/redis').RedisLike,
  replicateRun: vi.fn(),
}));

vi.mock('../src/env', async () => ({
  imageModel: (await import('../src/lib/image-models')).IMAGE_MODELS[0],
  env: stubs.env,
  hasSupabase: false,
  hasUpstash: false,
  isProd: false,
  isReplicateMock: false,
  redisKeyPrefix: '',
  get adsEnabled() {
    return stubs.adsEnabled;
  },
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
  insertGeneration: vi.fn(async () => undefined),
  listGenerations: vi.fn(),
  getGeneration: vi.fn(),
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

let server: Server;
let baseUrl: string;
let jpeg: Buffer;
let testNo = 0;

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

const globalKey = (): string => {
  const d = new Date();
  const day = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  return `cap:global:all:${day}`;
};

let network: string;
beforeEach(async () => {
  await stubs.redis.del(globalKey());
  // A fresh network per test (trust proxy = 1 takes the last XFF entry).
  testNo += 1;
  network = `198.51.100.${testNo}`;
  stubs.adsEnabled = true;
  stubs.replicateRun.mockReset();
  stubs.replicateRun.mockResolvedValue('https://replicate.delivery/out.png');
});

const headers = (user: string): Record<string, string> => ({
  'user-agent': `caps-test/${testNo}/${user}`,
  'x-forwarded-for': network,
});

const transform = (user: string): Promise<globalThis.Response> => {
  const fd = new FormData();
  fd.append('image', new Blob([jpeg], { type: 'image/jpeg' }), 'face.jpg');
  fd.append('styleId', '1');
  return fetch(`${baseUrl}/api/transform`, {
    method: 'POST',
    body: fd,
    headers: headers(user),
    signal: AbortSignal.timeout(5_000),
  });
};

const balance = async (user: string): Promise<{ freeRemaining: number; rewarded: number }> => {
  const res = await fetch(`${baseUrl}/api/billing/balance`, { headers: headers(user) });
  return (await res.json()).data;
};

describe('per-user credits', () => {
  it('parallel transforms are billed exactly once each (SEC-07)', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => transform('a')));

    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 200, 200, 403, 403, 403]);
    expect(stubs.replicateRun).toHaveBeenCalledTimes(QUOTA.FREE_DAILY);
    expect((await balance('a')).freeRemaining).toBe(0);
  });

  it('refunds the credit and the network slot when the upstream call fails', async () => {
    stubs.replicateRun.mockRejectedValueOnce(new Error('stub: upstream down'));

    const res = await transform('a');

    expect(res.status).toBe(502);
    expect((await balance('a')).freeRemaining).toBe(QUOTA.FREE_DAILY);
    // The slot came back too: the network still has its full allowance.
    const after = await Promise.all(Array.from({ length: IP_CAP }, (_, i) => transform(`u${i}`)));
    expect(after.every((r) => r.status === 200)).toBe(true);
  });

  it('refunds the credit, not the slot, when a step after the paid call fails', async () => {
    stubs.replicateRun.mockResolvedValueOnce({ unexpected: 'shape' });

    const res = await transform('a');

    expect(res.status).toBe(502);
    expect((await balance('a')).freeRemaining).toBe(QUOTA.FREE_DAILY);
    const after = await Promise.all(Array.from({ length: IP_CAP }, (_, i) => transform(`u${i}`)));
    expect(after.filter((r) => r.status === 200)).toHaveLength(IP_CAP - 1);
  });
});

describe('per-network daily cap (SEC-01)', () => {
  it('stops rotating anonymous users at the cap, with Retry-After', async () => {
    const results = await Promise.all(Array.from({ length: IP_CAP + 3 }, (_, i) => transform(`anon${i}`)));

    expect(results.filter((r) => r.status === 200)).toHaveLength(IP_CAP);
    const refused = results.filter((r) => r.status === 429);
    expect(refused).toHaveLength(3);
    const body = await refused[0]!.json();
    expect(body.error.code).toBe(ERROR_CODES.DAILY_LIMIT_REACHED);
    expect(body.error.details.retryAfterSeconds).toBeGreaterThan(0);
    expect(Number(refused[0]!.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(stubs.replicateRun).toHaveBeenCalledTimes(IP_CAP);
  });

  it('gives the refused user their credit back', async () => {
    await Promise.all(Array.from({ length: IP_CAP }, (_, i) => transform(`anon${i}`)));

    expect((await transform('late')).status).toBe(429);
    expect((await balance('late')).freeRemaining).toBe(QUOTA.FREE_DAILY);
  });

  it('counts another network separately', async () => {
    await Promise.all(Array.from({ length: IP_CAP }, (_, i) => transform(`anon${i}`)));
    network = `${network.replace(/\d+$/, '')}${200 + testNo}`;

    expect((await transform('elsewhere')).status).toBe(200);
  });
});

describe('global daily cap, the budget breaker (M2-00)', () => {
  it('stops every network once the service-wide count is reached', async () => {
    const networks = ['203.0.113.10', '203.0.113.11', '203.0.113.12', '203.0.113.13'];
    const results = await Promise.all(
      networks.flatMap((ip, n) =>
        [0, 1].map((u) => {
          network = ip;
          const fd = new FormData();
          fd.append('image', new Blob([jpeg], { type: 'image/jpeg' }), 'face.jpg');
          fd.append('styleId', '1');
          return fetch(`${baseUrl}/api/transform`, {
            method: 'POST',
            body: fd,
            headers: { 'user-agent': `global/${testNo}/${n}/${u}`, 'x-forwarded-for': ip },
          });
        }),
      ),
    );

    expect(results.filter((r) => r.status === 200)).toHaveLength(GLOBAL_CAP);
    const refused = results.filter((r) => r.status !== 200);
    expect(refused).toHaveLength(2);
    for (const r of refused) {
      expect(r.status).toBe(429);
      const body = await r.json();
      expect(body.error.code).toBe(ERROR_CODES.CAPACITY_REACHED);
      expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    }
    expect(stubs.replicateRun).toHaveBeenCalledTimes(GLOBAL_CAP);
  });

  it('refunds the credit and the network slot of a refused request', async () => {
    await Promise.all(Array.from({ length: IP_CAP }, (_, i) => transform(`a${i}`)));
    network = '203.0.113.99';
    await Promise.all([transform('b0'), transform('b1')]);

    expect((await transform('b2')).status).toBe(429);
    expect((await balance('b2')).freeRemaining).toBe(QUOTA.FREE_DAILY);
    // b2's network slot came back: after the breaker resets, the network has 2 left.
    await stubs.redis.del(globalKey());
    const after = await Promise.all([transform('b3'), transform('b4'), transform('b5')]);
    expect(after.map((r) => r.status).sort()).toEqual([200, 200, 429]);
  });
});

describe('ad routes behind ADS_ENABLED (SEC-02)', () => {
  const adSession = (): Promise<globalThis.Response> =>
    fetch(`${baseUrl}/api/billing/ad-session`, { method: 'POST', headers: headers('ads') });

  it('answer 404 while ads are off', async () => {
    stubs.adsEnabled = false;

    const res = await adSession();
    const claim = await fetch(`${baseUrl}/api/billing/grant-reward`, {
      method: 'POST',
      headers: { ...headers('ads'), 'content-type': 'application/json' },
      body: JSON.stringify({ nonce: crypto.randomUUID() }),
    });

    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe(ERROR_CODES.NOT_FOUND);
    expect(claim.status).toBe(404);
  });

  it('issue a session while ads are on', async () => {
    const res = await adSession();

    expect(res.status).toBe(200);
    expect((await res.json()).data.nonce).toEqual(expect.any(String));
  });
});

it('the in-memory Redis is the real implementation', () => {
  expect(stubs.redis).toBeInstanceOf(InMemoryRedis);
});

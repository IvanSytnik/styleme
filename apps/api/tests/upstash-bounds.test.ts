/**
 * The Upstash client is bounded (M1-04): a stalled or unreachable REST
 * endpoint makes a command REJECT within its timeout and retry budget. It
 * must never hang, and never resolve with a made-up value.
 *
 * Talks to a loopback HTTP server only; env.ts is mocked so no .env loads.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/env', () => ({
  env: {},
  hasUpstash: false,
  redisKeyPrefix: '',
}));
vi.mock('../src/logger', async () => {
  const { default: pino } = await import('pino');
  return { logger: pino({ level: 'silent' }) };
});

import { UPSTASH_RETRIES, createUpstashRedis } from '../src/lib/redis';

const TEST_TIMEOUT_MS = 200;

let server: Server | undefined;

/** Start a loopback server with the given handler; resolves to its base URL. */
const serve = (handler: Parameters<typeof createServer>[1]): Promise<string> =>
  new Promise((resolve) => {
    server = createServer(handler).listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`);
    });
  });

afterEach(async () => {
  if (!server) return;
  server.closeAllConnections();
  await new Promise((resolve) => server!.close(resolve));
  server = undefined;
});

describe('createUpstashRedis bounds', () => {
  it('rejects a command whose response never arrives, within the timeout', async () => {
    const url = await serve(() => undefined);
    const redis = createUpstashRedis(url, 'stub', { requestTimeoutMs: TEST_TIMEOUT_MS });
    const started = Date.now();

    await expect(redis.get('k')).rejects.toThrow();

    expect(Date.now() - started).toBeLessThan(TEST_TIMEOUT_MS + 500);
  });

  it('rejects a command whose response body stalls', async () => {
    const url = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"result":');
    });
    const redis = createUpstashRedis(url, 'stub', { requestTimeoutMs: TEST_TIMEOUT_MS });

    await expect(redis.get('k')).rejects.toThrow();
  });

  it(`gives up after ${UPSTASH_RETRIES} retries when connections drop`, async () => {
    let attempts = 0;
    const url = await serve((req) => {
      attempts += 1;
      req.socket.destroy();
    });
    const redis = createUpstashRedis(url, 'stub', { requestTimeoutMs: 5_000 });

    await expect(redis.incr('k')).rejects.toThrow();

    expect(attempts).toBe(UPSTASH_RETRIES + 1);
  });

  it('still returns results from a healthy endpoint', async () => {
    const url = await serve((req, res) => {
      // The SDK auto-pipelines: /pipeline expects one result per command.
      const body = req.url?.endsWith('/pipeline') ? [{ result: 7 }] : { result: 7 };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
    const redis = createUpstashRedis(url, 'stub', { requestTimeoutMs: TEST_TIMEOUT_MS });

    await expect(redis.incr('k')).resolves.toBe(7);
  });
});

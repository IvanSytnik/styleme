/**
 * M1-04: bad input and stalled upstreams end in a stable 4xx/5xx envelope,
 * never a bare 500 or a request that hangs.
 *
 * Same harness as redis-failure.test.ts: env, Redis, DB and Replicate are
 * stubbed; the only sockets are loopback ones to the Express app under test.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import sharp from 'sharp';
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

/** Short upstream budget so the deadline tests finish in well under a second. */
const { TEST_UPSTREAM_DEADLINE_MS } = vi.hoisted(() => ({ TEST_UPSTREAM_DEADLINE_MS: 300 }));
vi.mock('@styleme/shared', async (importOriginal) => {
  const shared = await importOriginal<typeof import('@styleme/shared')>();
  return { ...shared, LIMITS: { ...shared.LIMITS, UPSTREAM_DEADLINE_MS: TEST_UPSTREAM_DEADLINE_MS } };
});
vi.mock('../src/env', async () => ({
  imageModel: (await import('../src/lib/image-models')).IMAGE_MODELS[0],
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
  deleteGeneration: vi.fn(),
  deleteAllGenerations: vi.fn(),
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

describe('image content validation (SEC-05)', () => {
  const RESULT_URL = 'https://replicate.test/out.jpg';

  const solid = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: '#c08040' } });

  let jpeg: Buffer;
  beforeAll(async () => {
    jpeg = await solid(64, 64).jpeg().toBuffer();
  });

  /** multipart upload with the MIME type the client claims, whatever the bytes are. */
  const upload = (
    path: string,
    files: Record<string, { bytes: Buffer | string; type: string }>,
    fields: Record<string, string> = {},
  ): Promise<globalThis.Response> => {
    const fd = new FormData();
    for (const [name, { bytes, type }] of Object.entries(files)) {
      fd.append(name, new Blob([bytes], { type }), `${name}.bin`);
    }
    for (const [name, value] of Object.entries(fields)) fd.append(name, value);
    return post(path, { body: fd });
  };

  const preset = (bytes: Buffer | string, type = 'image/jpeg') =>
    upload('/api/transform', { image: { bytes, type } }, { styleId: '1' });

  const expectInvalidImage = async (res: globalThis.Response): Promise<void> => {
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      success: false,
      error: { code: ERROR_CODES.INVALID_IMAGE },
    });
    expect(stubs.replicateRun).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    stubs.replicateRun.mockResolvedValue(RESULT_URL);
  });

  it('accepts a real JPEG and sends a JPEG data URL upstream', async () => {
    const res = await preset(jpeg);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, data: { resultImage: RESULT_URL } });
    const [, { input }] = stubs.replicateRun.mock.calls[0] as [string, { input: { image_input: string[] } }];
    expect(input.image_input[0]).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('rejects SVG bytes declared as image/jpeg', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64"/></svg>';

    await expectInvalidImage(await preset(svg));
  });

  it('rejects bytes that are not an image at all', async () => {
    await expectInvalidImage(await preset('definitely not an image', 'image/png'));
  });

  it('accepts PNG bytes labelled image/jpeg: the bytes decide, not the label', async () => {
    // PNG bytes labelled JPEG are fine: the bytes decide, and PNG is allowed.
    const png = await solid(64, 64).png().toBuffer();

    const res = await preset(png, 'image/jpeg');

    expect(res.status).toBe(200);
  });

  it('rejects a decodable format outside the allowlist', async () => {
    const gif = await solid(64, 64).gif().toBuffer();

    await expectInvalidImage(await preset(gif, 'image/jpeg'));
  });

  it(`rejects an image over ${LIMITS.MAX_INPUT_PIXELS} pixels before decoding it`, async () => {
    // A flat colour compresses to a few KB, far under the 2 MB upload limit.
    const huge = await solid(5000, 4000).png({ compressionLevel: 9 }).toBuffer();
    expect(huge.length).toBeLessThan(LIMITS.MAX_FILE_SIZE_BYTES);

    await expectInvalidImage(await preset(huge, 'image/png'));
  });

  it('rejects a truncated JPEG', async () => {
    const big = await sharp({
      create: { width: 512, height: 512, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 40 } },
    })
      .jpeg()
      .toBuffer();

    await expectInvalidImage(await preset(big.subarray(0, Math.floor(big.length / 2))));
  });

  it('validates the reference photo too', async () => {
    const res = await upload('/api/transform/reference', {
      image: { bytes: jpeg, type: 'image/jpeg' },
      reference: { bytes: '<svg xmlns="http://www.w3.org/2000/svg"/>', type: 'image/jpeg' },
    });

    await expectInvalidImage(res);
  });
});

describe('upstream deadline (UX-01)', () => {
  let jpeg: Buffer;
  beforeAll(async () => {
    jpeg = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#406080' } })
      .jpeg()
      .toBuffer();
  });

  const presetTransform = (): Promise<globalThis.Response> => {
    const fd = new FormData();
    fd.append('image', new Blob([jpeg], { type: 'image/jpeg' }), 'face.jpg');
    fd.append('styleId', '1');
    return post('/api/transform', { body: fd });
  };

  const expectTimedOut = async (res: globalThis.Response): Promise<void> => {
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({
      success: false,
      error: {
        code: ERROR_CODES.UPSTREAM_FAILED,
        message: 'Image generation timed out',
        details: { timeoutMs: TEST_UPSTREAM_DEADLINE_MS },
      },
    });
    // No credit consumed, nothing recorded.
    expect(stubs.insertGeneration).not.toHaveBeenCalled();
  };

  it('answers 504 when Replicate never settles, and aborts the signal run() was given', async () => {
    stubs.replicateRun.mockReturnValue(new Promise(() => undefined));
    const started = Date.now();

    const res = await presetTransform();

    await expectTimedOut(res);
    expect(Date.now() - started).toBeLessThan(TEST_UPSTREAM_DEADLINE_MS + 1_000);
    const [, options] = stubs.replicateRun.mock.calls[0] as [string, { signal: AbortSignal }];
    expect(options.signal.aborted).toBe(true);
  });

  it('does not wait out a 429 retry_after that would pass the deadline', async () => {
    const throttled = Object.assign(
      new Error('Request failed with status 429 Too Many Requests: {"retry_after": 10}'),
      { name: 'ApiError' },
    );
    stubs.replicateRun.mockRejectedValue(throttled);

    const res = await presetTransform();

    await expectTimedOut(res);
    expect(stubs.replicateRun).toHaveBeenCalledOnce();
  });

  it('still returns the result when Replicate answers within the deadline', async () => {
    stubs.replicateRun.mockResolvedValue('https://replicate.test/fast.jpg');

    const res = await presetTransform();

    expect(res.status).toBe(200);
    expect(stubs.insertGeneration).toHaveBeenCalledOnce();
  });
});

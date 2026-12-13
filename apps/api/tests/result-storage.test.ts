/**
 * Result persistence (M1-07): results are copied into private Storage and
 * served by signed URL; any Storage failure falls back to the upstream URL
 * instead of losing the paid result.
 *
 * Supabase is a stub (storage bucket API only); the upstream image comes from
 * a loopback HTTP server. env.ts is mocked so no .env loads.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { LIMITS } from '@styleme/shared';

const stubs = vi.hoisted(() => {
  const bucket = {
    upload: vi.fn(),
    createSignedUrls: vi.fn(),
  };
  return {
    bucket,
    admin: { storage: { from: vi.fn(() => bucket) } } as { storage: { from: () => typeof bucket } } | null,
    redis: { get: vi.fn(), set: vi.fn(), incr: vi.fn(), expire: vi.fn(), ttl: vi.fn(), del: vi.fn() },
    replicateRun: vi.fn(),
    insertGeneration: vi.fn(),
  };
});

vi.mock('@styleme/shared', async (importOriginal) => {
  const shared = await importOriginal<typeof import('@styleme/shared')>();
  return { ...shared, LIMITS: { ...shared.LIMITS, PERSIST_RESULT_TIMEOUT_MS: 300 } };
});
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
  get supabaseAdmin() {
    return stubs.admin;
  },
  supabasePublic: null,
}));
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
import {
  RESULTS_BUCKET,
  UPSTREAM_URL_LIFETIME_MS,
  persistResult,
  resolveResultUrls,
} from '../src/lib/result-storage';

type Upstream = 'png' | '404' | 'stall';

let upstreamMode: Upstream;
let upstream: Server;
let upstreamUrl: string;
let png: Buffer;

const SIGNED = (path: string): string => `https://storage.test/sign/${path}?token=t`;

beforeAll(async () => {
  png = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#336699' } })
    .png()
    .toBuffer();
  await new Promise<void>((resolve) => {
    upstream = createServer((_req, res) => {
      if (upstreamMode === '404') res.writeHead(404).end('gone');
      else if (upstreamMode === 'png') res.writeHead(200, { 'content-type': 'image/png' }).end(png);
      // 'stall': never answer
    }).listen(0, '127.0.0.1', resolve);
  });
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/out.png`;
});

afterAll(async () => {
  upstream.closeAllConnections();
  await new Promise((resolve) => upstream.close(resolve));
});

beforeEach(() => {
  vi.resetAllMocks();
  upstreamMode = 'png';
  stubs.admin = { storage: { from: vi.fn(() => stubs.bucket) } };
  stubs.bucket.upload.mockResolvedValue({ data: { path: 'x' }, error: null });
  stubs.bucket.createSignedUrls.mockImplementation(async (paths: string[]) => ({
    data: paths.map((path) => ({ path, signedUrl: SIGNED(path), error: null })),
    error: null,
  }));
});

afterEach(() => {
  upstream.closeAllConnections();
});

describe('persistResult', () => {
  const input = () => ({ userId: 'user-1', generationId: 'gen-1', sourceUrl: upstreamUrl });

  it('uploads the result as JPEG to <user>/<generation>.jpg in the results bucket', async () => {
    await expect(persistResult(input())).resolves.toBe('user-1/gen-1.jpg');

    expect(stubs.admin!.storage.from).toHaveBeenCalledWith(RESULTS_BUCKET);
    const [path, body, options] = stubs.bucket.upload.mock.calls[0] as [string, Buffer, object];
    expect(path).toBe('user-1/gen-1.jpg');
    expect(options).toEqual({ contentType: 'image/jpeg', upsert: false });
    expect((await sharp(body).metadata()).format).toBe('jpeg');
  });

  it('accepts the data: URL the Replicate mock returns', async () => {
    const dataUrl = `data:image/png;base64,${png.toString('base64')}`;

    await expect(persistResult({ ...input(), sourceUrl: dataUrl })).resolves.toBe('user-1/gen-1.jpg');
  });

  it('resolves null, without uploading, when the download fails', async () => {
    upstreamMode = '404';

    await expect(persistResult(input())).resolves.toBeNull();
    expect(stubs.bucket.upload).not.toHaveBeenCalled();
  });

  it('resolves null when the upload fails', async () => {
    stubs.bucket.upload.mockResolvedValue({ data: null, error: new Error('bucket not found') });

    await expect(persistResult(input())).resolves.toBeNull();
  });

  it('resolves null within the time budget when the upstream stalls', async () => {
    upstreamMode = 'stall';
    const started = Date.now();

    await expect(persistResult(input())).resolves.toBeNull();
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it('resolves null when Storage is not configured', async () => {
    stubs.admin = null;

    await expect(persistResult(input())).resolves.toBeNull();
  });
});

describe('resolveResultUrls', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  const ago = (ms: number): string => new Date(now - ms).toISOString();

  it('signs stored rows in one call and keeps live upstream URLs for unstored ones', async () => {
    const urls = await resolveResultUrls(
      [
        { result_path: 'u/a.jpg', result_url: 'https://replicate.test/a', created_at: ago(5 * 86_400_000) },
        { result_path: null, result_url: 'https://replicate.test/fresh', created_at: ago(60_000) },
        { result_path: null, result_url: 'https://replicate.test/dead', created_at: ago(UPSTREAM_URL_LIFETIME_MS + 1) },
      ],
      now,
    );

    expect(urls).toEqual([SIGNED('u/a.jpg'), 'https://replicate.test/fresh', null]);
    expect(stubs.bucket.createSignedUrls).toHaveBeenCalledOnce();
    expect(stubs.bucket.createSignedUrls).toHaveBeenCalledWith(['u/a.jpg'], LIMITS.RESULT_SIGNED_URL_TTL_SECONDS);
  });

  it('reports a stored row as unavailable when signing fails, never the dead upstream URL', async () => {
    stubs.bucket.createSignedUrls.mockResolvedValue({ data: null, error: new Error('storage down') });

    const urls = await resolveResultUrls(
      [{ result_path: 'u/a.jpg', result_url: 'https://replicate.test/a', created_at: ago(1_000) }],
      now,
    );

    expect(urls).toEqual([null]);
  });

  it('does not call Storage for a page without stored rows', async () => {
    await resolveResultUrls([], now);

    expect(stubs.bucket.createSignedUrls).not.toHaveBeenCalled();
  });
});

describe('POST /api/transform with Storage', () => {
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
    stubs.redis.incr.mockResolvedValue(1);
    stubs.redis.expire.mockResolvedValue(1);
    stubs.redis.ttl.mockResolvedValue(60);
    stubs.redis.get.mockResolvedValue(null);
    stubs.replicateRun.mockResolvedValue(upstreamUrl);
  });

  const transform = async (): Promise<{ status: number; body: { data: { resultImage: string; generationId: string } } }> => {
    const fd = new FormData();
    fd.append('image', new Blob([jpeg], { type: 'image/jpeg' }), 'face.jpg');
    fd.append('styleId', '1');
    const res = await fetch(`${baseUrl}/api/transform`, { method: 'POST', body: fd, signal: AbortSignal.timeout(5_000) });
    return { status: res.status, body: await res.json() };
  };

  it('stores the result, records its path, and answers with a signed URL', async () => {
    const { status, body } = await transform();

    expect(status).toBe(200);
    const { generationId, resultImage } = body.data;
    const path = stubs.bucket.upload.mock.calls[0]?.[0] as string;
    expect(path).toMatch(new RegExp(`/${generationId}\\.jpg$`));
    expect(resultImage).toBe(SIGNED(path));
    expect(stubs.insertGeneration).toHaveBeenCalledWith(
      expect.objectContaining({ id: generationId, resultPath: path, resultUrl: upstreamUrl }),
    );
  });

  it('still answers 200 with the upstream URL when Storage fails, and records no path', async () => {
    stubs.bucket.upload.mockResolvedValue({ data: null, error: new Error('bucket not found') });

    const { status, body } = await transform();

    expect(status).toBe(200);
    expect(body.data.resultImage).toBe(upstreamUrl);
    expect(stubs.insertGeneration).toHaveBeenCalledWith(expect.objectContaining({ resultPath: null }));
  });
});

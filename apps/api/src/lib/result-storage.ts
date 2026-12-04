/**
 * Result images in private Supabase Storage (M1-07, audit F-01).
 *
 * Replicate's delivery URLs die after about an hour, so after a successful
 * generation the API copies the image into the private `generations` bucket
 * at '<user_id>/<generation_id>.jpg' and records that path on the row.
 * Clients only ever see short-lived signed URLs; the bucket has no RLS
 * policies, so only the service role can read or write it.
 *
 * Persisting is best effort and bounded (LIMITS.PERSIST_RESULT_TIMEOUT_MS):
 * the user has already paid for the result, so a storage failure must not
 * cost them the image. The transform then answers with the upstream URL and
 * the row is saved with result_path NULL. Failures are logged at error level
 * here (one Sentry event each), because nothing is thrown to the handler.
 */
import sharp from 'sharp';

import { LIMITS } from '@styleme/shared';

import { logger } from '../logger';
import { raceAbort } from './replicate-retry';
import { supabaseAdmin } from './supabase';

export const RESULTS_BUCKET = 'generations';

/** Replicate keeps delivery URLs alive for about an hour. */
export const UPSTREAM_URL_LIFETIME_MS = 60 * 60 * 1000;

export const resultObjectPath = (userId: string, generationId: string): string =>
  `${userId}/${generationId}.jpg`;

async function downloadResult(url: string, signal: AbortSignal): Promise<Buffer> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`Result download failed with HTTP ${res.status}`);
  }
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > LIMITS.MAX_RESULT_BYTES) {
    throw new Error(`Result is ${declared} bytes, over the ${LIMITS.MAX_RESULT_BYTES} limit`);
  }
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length > LIMITS.MAX_RESULT_BYTES) {
    throw new Error(`Result is ${body.length} bytes, over the ${LIMITS.MAX_RESULT_BYTES} limit`);
  }
  return body;
}

/** Re-encode as JPEG: one content type in the bucket, and far smaller than PNG. */
const toJpeg = (image: Buffer): Promise<Buffer> =>
  sharp(image, { limitInputPixels: LIMITS.MAX_INPUT_PIXELS })
    .jpeg({ quality: LIMITS.JPEG_QUALITY })
    .toBuffer();

export interface PersistResultInput {
  userId: string;
  generationId: string;
  /** Upstream result: an https URL, or a data: URL from the Replicate mock. */
  sourceUrl: string;
}

/**
 * Copy a result into Storage. Resolves to its object path, or null when
 * Storage is not configured or anything failed (never rejects).
 */
export async function persistResult(input: PersistResultInput): Promise<string | null> {
  const admin = supabaseAdmin;
  if (!admin) return null;

  const path = resultObjectPath(input.userId, input.generationId);
  const deadline = AbortSignal.timeout(LIMITS.PERSIST_RESULT_TIMEOUT_MS);
  const work = async (): Promise<void> => {
    const jpeg = await toJpeg(await downloadResult(input.sourceUrl, deadline));
    const { error } = await admin.storage
      .from(RESULTS_BUCKET)
      .upload(path, jpeg, { contentType: 'image/jpeg', upsert: false });
    if (error) throw new Error('Storage upload failed', { cause: error });
  };

  try {
    await raceAbort(work(), deadline);
    return path;
  } catch (err) {
    logger.error(
      { err, generationId: input.generationId, timedOut: deadline.aborted },
      '[result-storage] persist failed (non-fatal, serving upstream URL)',
    );
    return null;
  }
}

/**
 * Delete stored result objects. Throws if Storage reports an error, so the
 * caller does not scrub (forget) a path whose object may still exist.
 * Paths that no longer exist are not an error.
 */
export async function removeResultObjects(paths: readonly string[]): Promise<void> {
  if (!supabaseAdmin || paths.length === 0) return;
  const { error } = await supabaseAdmin.storage.from(RESULTS_BUCKET).remove([...paths]);
  if (error) throw new Error('Storage remove failed', { cause: error });
}

/** Signed URLs for stored results, keyed by path. Missing = could not sign. */
export async function signResultPaths(paths: readonly string[]): Promise<Map<string, string>> {
  const signed = new Map<string, string>();
  if (!supabaseAdmin || paths.length === 0) return signed;

  const { data, error } = await supabaseAdmin.storage
    .from(RESULTS_BUCKET)
    .createSignedUrls([...paths], LIMITS.RESULT_SIGNED_URL_TTL_SECONDS);
  if (error) {
    logger.error({ err: error, count: paths.length }, '[result-storage] signing failed');
    return signed;
  }
  for (const entry of data ?? []) {
    if (entry.path && entry.signedUrl && !entry.error) signed.set(entry.path, entry.signedUrl);
  }
  return signed;
}

export interface ResultLocation {
  result_path: string | null;
  result_url: string | null;
  created_at: string;
}

/**
 * The URL a client should load for each row, or null if the image is gone:
 *  - stored → its signed URL (null if signing failed);
 *  - not stored → the upstream URL while it is still alive, else null.
 */
export async function resolveResultUrls(
  rows: readonly ResultLocation[],
  now: number = Date.now(),
): Promise<(string | null)[]> {
  const paths = rows.flatMap((row) => (row.result_path ? [row.result_path] : []));
  const signed = await signResultPaths(paths);
  return rows.map((row) => {
    if (row.result_path) return signed.get(row.result_path) ?? null;
    const age = now - Date.parse(row.created_at);
    return row.result_url && age < UPSTREAM_URL_LIFETIME_MS ? row.result_url : null;
  });
}

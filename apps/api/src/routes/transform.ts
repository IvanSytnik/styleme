/**
 * Transform routes.
 *
 *  POST /api/transform           — preset hairstyle by styleId
 *  POST /api/transform/custom    — free-form description
 *  POST /api/transform/reference — main + reference image
 *
 * All endpoints require auth, are user-rate-limited, quota-checked, and
 * record each successful generation to Supabase.
 *
 * Wire format: `multipart/form-data` (no more 50 MB base64 in JSON).
 *
 * Hotfix (post-Day 4): server-side retry with backoff for Replicate 429.
 * Day 5 (ADR-008): insertGeneration now carries `mode` + `customPrompt`
 * so history can drive deterministic Regenerate.
 * Day 7 (ADR-010): `getPromptById` → `getPrompt('hairstyle', id)`.
 * `styleName` is now written from `HAIRSTYLE_CANONICAL_NAME_EN` — it is
 * a debug/analytics label only, never rendered as-is in the UI (the web
 * app resolves display names client-side via i18n, keyed by styleId).
 * `'Reference photo'` literal below stays server-side only for the same
 * reason — the UI never reads `TransformResult.style` for display.
 * Day 8 (ADR-011): retry/output helpers extracted to lib/replicate-retry.ts
 * for unit testing; prompt typos fixed ("thehair" → "the hair",
 * "Keepthe" → "Keep the").
 * Day 8 Wave 2a (ADR-012): REPLICATE_MOCK=1 short-circuits ONLY the model
 * call (runReplicateMock) — auth, rate limit, quota, sharp, DB insert all
 * stay real. Forbidden in production (env.ts fail-fast).
 * Day 8 Wave 2b: multer bumped 1.4.5-lts → 2.x (dicer→busboy, closes the
 * ReDoS-class advisories). fileFilter now throws a typed UnsupportedMimeError
 * so the error handler can map it (and MulterError size limits) to stable
 * envelope codes instead of a generic 500.
 * M1-04 (SEC-05): images are validated by their bytes, not the declared MIME
 * type, and decoding is pixel-bounded — see lib/image-input.ts.
 * M1-04 (UX-01): the whole upstream call, retries included, runs under
 * LIMITS.UPSTREAM_DEADLINE_MS; on expiry it answers 504 and the prediction
 * is cancelled. Before this a stalled Replicate call hung forever.
 * M1-07: each result is copied into private Storage and answered with a
 * signed URL (lib/result-storage.ts); the upstream URL is the fallback.
 * ADR-010 seam 1: every generation row records its catalog `domain`. These
 * routes serve the hairstyle catalog only; a second domain passes its own
 * value through RunTransformArgs.domain.
 * M1-05 (ADR-020): a credit and a slot of the client network's daily cap are
 * reserved atomically BEFORE the paid call, instead of a racy balance read
 * before it and a charge after it (9 of 10 parallel generations went
 * unbilled). The credit is refunded whenever the user gets no result; the
 * network slot only when the upstream call never succeeded, because the
 * cap counts spend. Redis failing here answers 503 (fail closed).
 * M2-00 (ADR-021): a third reservation, the service's daily cap (budget
 * breaker); full → 429 CAPACITY_REACHED until midnight UTC.
 * M1-02 (ADR-022): the model id, its input shape and its cost come from the
 * spec IMAGE_MODEL selects (lib/image-models.ts), not from this file.
 * M2-06 (FEAT-08, UX-04): each transform carries a client-chosen requestId
 * (lib/transform-requests.ts). It is claimed before any reservation (a repeat
 * is 409 DUPLICATE_REQUEST, never a second charge), becomes the generation
 * id, and its outcome is readable at GET /api/transform/status/:id, so a
 * reloaded page can still show the result it paid for.
 */

import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { Router, type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import Replicate from 'replicate';

import {
  ACCEPTED_MIME_TYPES,
  ERROR_CODES,
  HAIRSTYLES_UI_BY_ID,
  HAIRSTYLE_CANONICAL_NAME_EN,
  LIMITS,
  idParamSchema,
  isValidStyleId,
  transformByStyleIdSchema,
  transformCustomSchema,
  transformReferenceSchema,
  type ApiResponse,
  type CatalogDomain,
  type GenerationMode,
  type TransformResult,
  type TransformStatus,
} from '@styleme/shared';
import { getPrompt } from '@styleme/shared/hairstyles/prompts';

import { recordEvent } from '../db/events';
import { getGeneration, insertGeneration } from '../db/generations';
import { env, imageModel, isReplicateMock } from '../env';
import { prepareImage } from '../lib/image-input';
import {
  GLOBAL_DAILY_CAP,
  ipBucket,
  releaseGlobalSlot,
  releaseIpSlot,
  reserveGlobalSlot,
  reserveIpSlot,
} from '../lib/daily-caps';
import { refundCredit, reserveCredit, type CreditReservation } from '../lib/quota';
import { persistResult, signResultPaths } from '../lib/result-storage';
import { runReplicateMock } from '../lib/replicate-mock';
import {
  claimTransformRequest,
  finishTransformRequest,
  readTransformRequest,
} from '../lib/transform-requests';
import {
  REPLICATE_MAX_ATTEMPTS,
  extractResultUrl,
  isReplicate429,
  parseRetryAfterMs,
  raceAbort,
} from '../lib/replicate-retry';
import { logger } from '../logger';
import { requireAuth } from '../middleware/auth';
import { HttpError, UnsupportedMimeError, failClosed } from '../middleware/error-handler';
import { transformRateLimit } from '../middleware/rate-limit';
import { validate } from '../middleware/validate';

export const transformRouter = Router();


/** Catalog domain of every route in this file (ADR-010 seam 1). */
const TRANSFORM_DOMAIN: CatalogDomain = 'hairstyle';

const replicate = new Replicate({ auth: env.REPLICATE_API_TOKEN });

const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: { fileSize: LIMITS.MAX_FILE_SIZE_BYTES },
  fileFilter: (_req, file, cb) => {
    if ((ACCEPTED_MIME_TYPES as readonly string[]).includes(file.mimetype)) {
      cb(null, true);
    } else {
      // Typed error → discriminated by instanceof in the error handler,
      // not by matching a magic string in `message`.
      cb(new UnsupportedMimeError(file.mimetype));
    }
  },
});

/** The client address for the network cap, and the proxy hop count to check it by. */
function clientAddress(req: Request): { ip: string; forwardedHops: number } {
  const forwarded = req.header('x-forwarded-for');
  return {
    ip: req.ip ?? 'unknown',
    forwardedHops: forwarded ? forwarded.split(',').length : 0,
  };
}

const toDataUrl = (buffer: Buffer): string =>
  `data:image/jpeg;base64,${buffer.toString('base64')}`;

async function runReplicateWithRetry(input: unknown, userId: string): Promise<unknown> {
  if (isReplicateMock) {
    logger.warn({ userId }, '[transform] REPLICATE_MOCK active — returning canned image');
    return runReplicateMock();
  }
  // One budget for every attempt and every 429 wait (M1-04, UX-01).
  const deadline = AbortSignal.timeout(LIMITS.UPSTREAM_DEADLINE_MS);
  try {
    return await runReplicateAttempts(input, userId, deadline);
  } catch (err) {
    if (!deadline.aborted) throw err;
    throw new HttpError(
      504,
      ERROR_CODES.UPSTREAM_FAILED,
      'Image generation timed out',
      { timeoutMs: LIMITS.UPSTREAM_DEADLINE_MS },
      err,
    );
  }
}

async function runReplicateAttempts(
  input: unknown,
  userId: string,
  deadline: AbortSignal,
): Promise<unknown> {
  let lastRetryAfterMs = 0;
  for (let attempt = 1; attempt <= REPLICATE_MAX_ATTEMPTS; attempt += 1) {
    try {
      // The signal also reaches run(), which cancels the prediction at its
      // next poll, so an abandoned run stops being billed.
      return await raceAbort(
        replicate.run(imageModel.replicateModel, {
          input: input as Record<string, unknown>,
          signal: deadline,
        }),
        deadline,
      );
    } catch (err) {
      if (!isReplicate429(err)) throw err;
      lastRetryAfterMs = parseRetryAfterMs(err);
      if (attempt < REPLICATE_MAX_ATTEMPTS) {
        logger.warn(
          { userId, attempt, retryAfterMs: lastRetryAfterMs },
          '[transform] replicate 429, retrying',
        );
        await sleep(lastRetryAfterMs, undefined, { signal: deadline });
        continue;
      }
      logger.warn(
        { userId, attempts: REPLICATE_MAX_ATTEMPTS },
        '[transform] replicate 429, giving up',
      );
      throw new HttpError(
        429,
        ERROR_CODES.RATE_LIMITED,
        'Servers are busy right now. Please try again in a moment.',
        { retryAfterMs: lastRetryAfterMs, attempts: REPLICATE_MAX_ATTEMPTS },
      );
    }
  }
  throw new HttpError(500, ERROR_CODES.INTERNAL_ERROR, 'Retry loop exited unexpectedly');
}

interface RunTransformArgs {
  userId: string;
  /** M2-06: the client's request id (or one picked here); the generation's id. */
  requestId: string;
  /** req.ip: the per-network daily cap's key (ADR-020). */
  ip: string;
  /** Entries in X-Forwarded-For, logged to verify TRUST_PROXY_HOPS (SEC-08). */
  forwardedHops: number;
  imageBuffer: Buffer;
  refBuffer?: Buffer;
  prompt: string;
  domain: CatalogDomain;
  /** Day 5: recorded on the row so Regenerate can reconstruct the pipeline. */
  mode: GenerationMode;
  styleId: number | null;
  /** Day 7: debug/analytics label only — see file header. */
  styleName: string;
  /** Only meaningful when mode === 'custom'. */
  customPrompt: string | null;
}

/**
 * M2-06: claim the request id, run the transform, record the outcome under
 * the id. A repeat of a claimed id is refused before anything is reserved
 * and leaves the first request's record alone.
 */
async function runTransform(args: RunTransformArgs): Promise<TransformResult> {
  const claimed = await failClosed(() => claimTransformRequest(args.userId, args.requestId));
  if (!claimed) {
    throw new HttpError(409, ERROR_CODES.DUPLICATE_REQUEST, 'This request was already sent');
  }
  try {
    const result = await runClaimedTransform(args);
    await recordOutcome(args, { ok: true });
    return result;
  } catch (err) {
    await recordOutcome(args, {
      ok: false,
      code: err instanceof HttpError ? err.code : ERROR_CODES.INTERNAL_ERROR,
    });
    throw err;
  }
}

/** Best effort: without it a reloaded page waits out the 'pending' record. */
async function recordOutcome(
  args: RunTransformArgs,
  outcome: Parameters<typeof finishTransformRequest>[2],
): Promise<void> {
  try {
    await finishTransformRequest(args.userId, args.requestId, outcome);
  } catch (err) {
    logger.warn({ err, userId: args.userId }, '[transform] could not record the request outcome');
  }
}

/**
 * M1-11 (ADR-019): the funnel's generation events are recorded here, not by
 * the client — quota_hit (scope user or ip), then generate_start /
 * generate_ok / generate_fail (with the error code). Fire-and-forget:
 * recordEvent never rejects.
 */
async function runClaimedTransform(args: RunTransformArgs): Promise<TransformResult> {
  const start = Date.now();
  const event = (name: 'quota_hit' | 'generate_start' | 'generate_ok' | 'generate_fail', props = {}): void => {
    void recordEvent({ name, userId: args.userId, props: { mode: args.mode, ...props } });
  };

  // 1. Reserve a credit, then a slot of the network's and the service's
  //    daily caps. Each reservation adds its release to `caps`.
  const credit = await failClosed(() => reserveCredit(args.userId));
  if (!credit.ok) {
    event('quota_hit', { scope: 'user' });
    throw new HttpError(403, ERROR_CODES.QUOTA_EXCEEDED, 'No credits remaining', {
      balance: credit.balance,
    });
  }
  const caps: Array<() => Promise<void>> = [];
  try {
    const ipSlot = await failClosed(() => reserveIpSlot(args.ip));
    if (!ipSlot.ok) {
      event('quota_hit', { scope: 'ip' });
      throw new HttpError(
        429,
        ERROR_CODES.DAILY_LIMIT_REACHED,
        'Daily generation limit reached for this network',
        { retryAfterSeconds: ipSlot.resetInSeconds },
      );
    }
    caps.push(() => releaseIpSlot(ipSlot.slot));
    logger.info(
      { userId: args.userId, ipBucket: ipBucket(args.ip), used: ipSlot.used, forwardedHops: args.forwardedHops },
      '[caps] ip slot',
    );

    const globalSlot = await failClosed(() => reserveGlobalSlot());
    if (!globalSlot.ok) {
      event('quota_hit', { scope: 'global' });
      logger.warn({ cap: GLOBAL_DAILY_CAP }, '[caps] global daily cap reached');
      // 429, not 503: an expected state, and every 5xx is a Sentry event.
      throw new HttpError(
        429,
        ERROR_CODES.CAPACITY_REACHED,
        "Today's free capacity is used up",
        { retryAfterSeconds: globalSlot.resetInSeconds },
      );
    }
    caps.push(() => releaseGlobalSlot(globalSlot.slot));
  } catch (err) {
    await settle(credit.reservation, caps);
    throw err;
  }

  event('generate_start');
  const progress = { upstreamDone: false };
  try {
    const result = await generate(args, start, credit.balance, progress);
    event('generate_ok', { ms: result.processingTime, stored: result.stored });
    return result.response;
  } catch (err) {
    event('generate_fail', { code: err instanceof HttpError ? err.code : ERROR_CODES.INTERNAL_ERROR });
    // Caps count spend: once the upstream call succeeded, its slots stay taken.
    await settle(credit.reservation, progress.upstreamDone ? [] : caps);
    throw err;
  }
}

/**
 * Hand back what a failed transform reserved: the credit, and the cap slots
 * passed in. Best effort: a failed refund is logged, and the request's own
 * error is what the client sees.
 */
async function settle(credit: CreditReservation, caps: Array<() => Promise<void>>): Promise<void> {
  const results = await Promise.allSettled([refundCredit(credit), ...caps.map((release) => release())]);
  for (const r of results) {
    if (r.status === 'rejected') {
      logger.warn({ err: r.reason, source: credit.source }, '[transform] refund failed');
    }
  }
}

/** Steps 2–5 of a transform, after the reservations. */
async function generate(
  args: RunTransformArgs,
  start: number,
  balance: TransformResult['balance'],
  progress: { upstreamDone: boolean },
): Promise<{ response: TransformResult; processingTime: number; stored: boolean }> {
  // 2. Validate the bytes and re-encode (400 INVALID_IMAGE on bad input)
  const mainDataUrl = toDataUrl(await prepareImage(args.imageBuffer));
  const refDataUrl = args.refBuffer ? toDataUrl(await prepareImage(args.refBuffer)) : undefined;

  // 3. Call upstream with retry
  const images = refDataUrl ? [mainDataUrl, refDataUrl] : [mainDataUrl];
  if (images.length > imageModel.maxInputImages) {
    throw new HttpError(400, ERROR_CODES.NOT_IMPLEMENTED, 'This mode is not available right now');
  }
  const input = imageModel.buildInput(args.prompt, images);
  let resultUrl: string;
  try {
    const output = await runReplicateWithRetry(input, args.userId);
    // Paid from here on: a later failure refunds the credit, not the network slot.
    progress.upstreamDone = true;
    resultUrl = extractResultUrl(output);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    // Logged (and reported) once, by the error handler, with err as cause.
    throw new HttpError(
      502,
      ERROR_CODES.UPSTREAM_FAILED,
      'Image generation failed upstream',
      undefined,
      err,
    );
  }

  // 4. Copy the result into private Storage (best effort, bounded) — the
  //    upstream URL dies in ~1 h. On failure the user still gets the image.
  const generationId = args.requestId;
  const resultPath = await persistResult({
    userId: args.userId,
    generationId,
    sourceUrl: resultUrl,
  });

  // 5. Record to DB (best-effort)
  await insertGeneration({
    id: generationId,
    userId: args.userId,
    domain: args.domain,
    mode: args.mode,
    styleId: args.styleId,
    styleName: args.styleName,
    customPrompt: args.customPrompt,
    resultUrl,
    resultPath,
    // Production specs always carry a cost (env-config admits no other).
    costCents: imageModel.costCents ?? 0,
  });

  const signed = resultPath ? await signResultPaths([resultPath]) : undefined;

  const processingTime = Date.now() - start;
  return {
    response: {
      resultImage: (resultPath && signed?.get(resultPath)) || resultUrl,
      style: args.styleName,
      processingTime,
      generationId,
      balance,
    },
    processingTime,
    stored: resultPath !== null,
  };
}

// ============================================================================
// POST /api/transform — preset
// ============================================================================

transformRouter.post(
  '/api/transform',
  requireAuth,
  transformRateLimit,
  upload.single('image'),
  validate(transformByStyleIdSchema),
  async (req: Request, res: Response<ApiResponse<TransformResult>>, next: NextFunction) => {
    try {
      if (!req.file) {
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'Image file is required');
      }
      const { styleId, requestId } = req.body as { styleId: number; requestId?: string };
      if (!isValidStyleId(styleId)) {
        throw new HttpError(400, ERROR_CODES.INVALID_STYLE_ID, 'Invalid hairstyle id');
      }
      // Confirm the id resolves in the UI catalog too (keeps both maps
      // in lockstep — a prompt with no UI entry, or vice versa, is a bug).
      if (!HAIRSTYLES_UI_BY_ID.has(styleId)) {
        throw new HttpError(500, ERROR_CODES.INTERNAL_ERROR, 'Style id missing from UI catalog');
      }
      const prompt = getPrompt(TRANSFORM_DOMAIN, styleId);
      if (!prompt) {
        throw new HttpError(500, ERROR_CODES.INTERNAL_ERROR, 'Prompt not found');
      }
      const styleName = HAIRSTYLE_CANONICAL_NAME_EN.get(styleId) ?? `Style #${styleId}`;
      const result = await runTransform({
        userId: req.user!.id,
        requestId: requestId ?? randomUUID(),
        ...clientAddress(req),
        imageBuffer: req.file.buffer,
        prompt,
        domain: TRANSFORM_DOMAIN,
        mode: 'preset',
        styleId,
        styleName,
        customPrompt: null,
      });
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  },
);

// ============================================================================
// POST /api/transform/custom
// ============================================================================

transformRouter.post(
  '/api/transform/custom',
  requireAuth,
  transformRateLimit,
  upload.single('image'),
  validate(transformCustomSchema),
  async (req: Request, res: Response<ApiResponse<TransformResult>>, next: NextFunction) => {
    try {
      if (!req.file) {
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'Image file is required');
      }
      const { hairstyle, requestId } = req.body as { hairstyle: string; requestId?: string };
      const prompt = `Change the hairstyle to ${hairstyle}. Keep the face exactly the same, only change the hair. Make it look natural and photorealistic.`;
      const result = await runTransform({
        userId: req.user!.id,
        requestId: requestId ?? randomUUID(),
        ...clientAddress(req),
        imageBuffer: req.file.buffer,
        prompt,
        domain: TRANSFORM_DOMAIN,
        mode: 'custom',
        styleId: null,
        styleName: hairstyle,
        customPrompt: hairstyle,
      });
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  },
);

// ============================================================================
// POST /api/transform/reference
// ============================================================================

transformRouter.post(
  '/api/transform/reference',
  requireAuth,
  transformRateLimit,
  upload.fields([
    { name: 'image', maxCount: 1 },
    { name: 'reference', maxCount: 1 },
  ]),
  validate(transformReferenceSchema),
  async (req: Request, res: Response<ApiResponse<TransformResult>>, next: NextFunction) => {
    try {
      const files = req.files as Record<string, Express.Multer.File[]> | undefined;
      const main = files?.image?.[0];
      const reference = files?.reference?.[0];
      if (!main || !reference) {
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'Both image and reference are required');
      }
      const prompt =
        'Copy the exact hairstyle from the second image and apply it to the person in the first image. Keep the face of the first person exactly the same, only change their hair to match the hairstyle, color, and style in the second image. Make it look natural and photorealistic.';
      const { requestId } = req.body as { requestId?: string };
      const result = await runTransform({
        userId: req.user!.id,
        requestId: requestId ?? randomUUID(),
        ...clientAddress(req),
        imageBuffer: main.buffer,
        refBuffer: reference.buffer,
        prompt,
        domain: TRANSFORM_DOMAIN,
        mode: 'reference',
        styleId: null,
        // Debug label only — UI shows a translated generic label instead.
        styleName: 'Reference photo (debug label)',
        customPrompt: null,
      });
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  },
);

// ============================================================================
// GET /api/transform/status/:id — M2-06
// ============================================================================

/**
 * What became of the caller's transform `id`. 'done' answers with the
 * generation (fresh signed URL). No record and no row → 404, as does a
 * 'done' whose row is missing (its best-effort insert failed): there is
 * nothing to show either way.
 */
transformRouter.get(
  '/api/transform/status/:id',
  requireAuth,
  validate(idParamSchema, 'params'),
  async (req: Request, res: Response<ApiResponse<TransformStatus>>, next: NextFunction) => {
    try {
      const userId = req.user!.id;
      const { id } = req.params as { id: string };
      const record = await failClosed(() => readTransformRequest(userId, id));
      if (record?.state === 'pending') {
        res.json({ success: true, data: { state: 'pending' } });
        return;
      }
      if (record?.state === 'failed') {
        res.json({ success: true, data: { state: 'failed', code: record.code } });
        return;
      }
      // 'done', or a record that expired: the row decides.
      const generation = await getGeneration(userId, id);
      if (!generation) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'No such transform');
      }
      res.json({ success: true, data: { state: 'done', generation } });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * Transform request ids (M2-06, FEAT-08 / UX-04).
 *
 * The client picks a UUID for each transform and sends it along. The api
 *  - claims it atomically before anything is reserved, so the same request
 *    sent twice (a remounted screen, a retried upload, a second tab) is
 *    refused with 409 DUPLICATE_REQUEST instead of being billed twice;
 *  - uses it as the generation row's id;
 *  - records the outcome under it, so a page that was reloaded, or whose
 *    response was lost, can read what happened (GET /api/transform/status/:id)
 *    instead of the user paying for a result they never see.
 *
 * Key: `txreq:{userId}:{requestId}`, scoped to the user so nobody can read or
 * block someone else's request. Values are flat strings, never JSON
 * (LESSONS_LEARNED #9): 'pending', 'done', or 'failed:{ERROR_CODE}'. Every
 * write sets LIMITS.TRANSFORM_REQUEST_TTL_SECONDS.
 */

import { ERROR_CODES, LIMITS, type ErrorCode } from '@styleme/shared';

import { redis as defaultRedis, type RedisLike } from './redis';

export type RequestState =
  | { state: 'pending' }
  | { state: 'done' }
  | { state: 'failed'; code: ErrorCode };

const KNOWN_CODES = new Set<string>(Object.values(ERROR_CODES));
const FAILED_PREFIX = 'failed:';

const keyOf = (userId: string, requestId: string): string => `txreq:${userId}:${requestId}`;

/** Parses a stored value; anything unrecognised reads as absent. */
export function parseRequestState(raw: unknown): RequestState | null {
  if (typeof raw !== 'string') return null;
  if (raw === 'pending' || raw === 'done') return { state: raw };
  if (raw.startsWith(FAILED_PREFIX)) {
    const code = raw.slice(FAILED_PREFIX.length);
    return { state: 'failed', code: KNOWN_CODES.has(code) ? (code as ErrorCode) : ERROR_CODES.INTERNAL_ERROR };
  }
  return null;
}

export interface TransformRequests {
  /** True when this call claimed the id; false when it was already used. */
  claim(userId: string, requestId: string): Promise<boolean>;
  finish(userId: string, requestId: string, outcome: { ok: true } | { ok: false; code: ErrorCode }): Promise<void>;
  read(userId: string, requestId: string): Promise<RequestState | null>;
}

export function createTransformRequests(
  redis: RedisLike,
  ttlSeconds: number = LIMITS.TRANSFORM_REQUEST_TTL_SECONDS,
): TransformRequests {
  return {
    async claim(userId, requestId) {
      const res = await redis.set(keyOf(userId, requestId), 'pending', { nx: true, ex: ttlSeconds });
      return res !== null;
    },
    async finish(userId, requestId, outcome) {
      const value = outcome.ok ? 'done' : `${FAILED_PREFIX}${outcome.code}`;
      await redis.set(keyOf(userId, requestId), value, { ex: ttlSeconds });
    },
    async read(userId, requestId) {
      return parseRequestState(await redis.get(keyOf(userId, requestId)));
    },
  };
}

const service = createTransformRequests(defaultRedis);

export const claimTransformRequest = service.claim;
export const finishTransformRequest = service.finish;
export const readTransformRequest = service.read;

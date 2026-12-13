/**
 * Redis client.
 *
 * Uses Upstash REST in production; falls back to an in-memory store in
 * development when credentials are absent. The in-memory store implements
 * the same minimal interface used by rate-limit and quota services.
 *
 * Production refuses to start without Upstash (enforced in env.ts).
 *
 * Day 6 (ADR-009): `del` typed as Promise<number> — its return value is
 * the arbiter for atomic nonce burn (first claimant gets 1, replays get 0).
 *
 * Day 8 (ADR-011): `RedisLike`, `InMemoryRedis` and `createUpstashRedis`
 * are exported so the dual-backend contract tests can instantiate both
 * backends explicitly. Runtime behavior is unchanged — the module still
 * selects the singleton at import time.
 *
 * IMPORTANT semantic note for all consumers: the Upstash REST client
 * AUTO-DESERIALIZES values on `get` — a stored "3" comes back as number 3,
 * stored JSON comes back as an object. The in-memory backend returns raw
 * strings. Therefore the interface types `get` as Promise<unknown> and
 * every consumer MUST coerce (see toInt/decodePayload patterns). Never
 * store JSON; store flat delimited strings. This is enforced by
 * tests/ad-session.contract.test.ts.
 *
 * M1-04: Upstash commands are bounded — 2 retries and a 2 s timeout per
 * command — instead of the SDK's unbounded defaults (see createUpstashRedis).
 *
 * M1-05: `incrby` added — every check-then-write on counters became a single
 * atomic increment whose return value decides (ADR-020).
 *
 * ADR-013: the singleton is wrapped with the environment key prefix
 * (`dev:` outside production, none in production) — see redis-prefix.ts.
 */

import { Redis } from '@upstash/redis';

import { env, hasUpstash, redisKeyPrefix } from '../env';
import { logger } from '../logger';
import { withKeyPrefix } from './redis-prefix';

export interface RedisLike {
  /**
   * Returns the stored value. NOTE: `unknown`, not `string | null` —
   * Upstash auto-deserializes ("3" → 3), in-memory returns raw strings.
   * Consumers must coerce defensively.
   */
  get(key: string): Promise<unknown>;
  /**
   * With `nx`, writes only when the key is absent and resolves to null when
   * it was present ('OK' otherwise). M2-06: the atomic claim of a request id.
   */
  set(key: string, value: string, opts?: { ex?: number; nx?: boolean }): Promise<unknown>;
  incr(key: string): Promise<number>;
  /**
   * Adds `increment` (may be negative) and returns the new value; a missing
   * key counts as 0. Like INCR it keeps the key's TTL. M1-05: the atomic
   * primitive behind credit reservation, refund and capped grants.
   */
  incrby(key: string, increment: number): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  ttl(key: string): Promise<number>;
  /** Returns the number of keys removed (0 or 1 for a single key). */
  del(key: string): Promise<number>;
}

export class InMemoryRedis implements RedisLike {
  private store = new Map<string, { value: string; expiresAt: number | null }>();

  private cleanup(key: string): void {
    const entry = this.store.get(key);
    if (entry && entry.expiresAt !== null && entry.expiresAt < Date.now()) {
      this.store.delete(key);
    }
  }

  async get(key: string): Promise<string | null> {
    this.cleanup(key);
    return this.store.get(key)?.value ?? null;
  }

  async set(key: string, value: string, opts?: { ex?: number; nx?: boolean }): Promise<'OK' | null> {
    this.cleanup(key);
    if (opts?.nx && this.store.has(key)) return null;
    const expiresAt = opts?.ex ? Date.now() + opts.ex * 1000 : null;
    this.store.set(key, { value, expiresAt });
    return 'OK';
  }

  async incr(key: string): Promise<number> {
    this.cleanup(key);
    const current = this.store.get(key);
    const next = current ? parseInt(current.value, 10) + 1 : 1;
    this.store.set(key, {
      value: String(next),
      expiresAt: current?.expiresAt ?? null,
    });
    return next;
  }

  async incrby(key: string, increment: number): Promise<number> {
    this.cleanup(key);
    const current = this.store.get(key);
    const next = (current ? parseInt(current.value, 10) : 0) + increment;
    this.store.set(key, {
      value: String(next),
      expiresAt: current?.expiresAt ?? null,
    });
    return next;
  }

  async expire(key: string, seconds: number): Promise<number> {
    const entry = this.store.get(key);
    if (!entry) return 0;
    entry.expiresAt = Date.now() + seconds * 1000;
    return 1;
  }

  async ttl(key: string): Promise<number> {
    this.cleanup(key);
    const entry = this.store.get(key);
    if (!entry) return -2;
    if (entry.expiresAt === null) return -1;
    return Math.max(0, Math.ceil((entry.expiresAt - Date.now()) / 1000));
  }

  async del(key: string): Promise<number> {
    this.cleanup(key);
    return this.store.delete(key) ? 1 : 0;
  }
}

/**
 * Upstash request bounds (M1-04). The SDK default is 5 retries with
 * exponential backoff (~4.3 s of sleeping) and no request timeout, so one
 * stalled REST call could hold a request open indefinitely. Upstash and the
 * API both run in Frankfurt; a healthy command takes a few ms.
 */
export const UPSTASH_RETRIES = 2;
export const UPSTASH_BACKOFF_BASE_MS = 50;
/** One budget per command, all of its attempts included. */
export const UPSTASH_REQUEST_TIMEOUT_MS = 2_000;

/** Explicit Upstash construction — used by the singleton AND by contract tests. */
export function createUpstashRedis(
  url: string,
  token: string,
  { requestTimeoutMs = UPSTASH_REQUEST_TIMEOUT_MS }: { requestTimeoutMs?: number } = {},
): RedisLike {
  return new Redis({
    url,
    token,
    retry: {
      retries: UPSTASH_RETRIES,
      backoff: (retryCount) => UPSTASH_BACKOFF_BASE_MS * 2 ** retryCount,
    },
    // Must be the FUNCTION form: given a plain AbortSignal, the SDK turns an
    // abort into a successful response whose result is the abort reason
    // (a fake value, not an error). The function form makes it throw.
    signal: () => AbortSignal.timeout(requestTimeoutMs),
  }) as unknown as RedisLike;
}

let _redis: RedisLike;
if (hasUpstash) {
  _redis = createUpstashRedis(env.UPSTASH_REDIS_REST_URL!, env.UPSTASH_REDIS_REST_TOKEN!);
  logger.info({ keyPrefix: redisKeyPrefix || '(none)' }, '[redis] Using Upstash');
} else {
  _redis = new InMemoryRedis();
  logger.warn('[redis] Using in-memory fallback (development only)');
}

export const redis = withKeyPrefix(_redis, redisKeyPrefix);

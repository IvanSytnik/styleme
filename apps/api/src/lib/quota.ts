/**
 * Quota service.
 *
 * Two pools of credits:
 *   - free: N per day, resets at 00:00 UTC
 *   - rewarded: granted via ad-view callbacks, expires after TTL
 *
 * Consumption order: free first, then rewarded. This is the cheapest
 * path for the user (their rewarded credits don't burn while free are
 * still available).
 *
 * All state lives in Redis under namespaced keys; the database stores
 * the audit trail (generations table), not the counter itself.
 *
 * Day 8 (ADR-011): logic moved into `createQuotaService(redis)` for
 * dual-backend testing; module-level exports are wrappers over the
 * default instance (route handlers untouched). Counter reads hardened
 * with `toInt` — Upstash auto-deserializes "3" → number 3, so
 * `parseInt(value, 10)` only worked via implicit String() coercion.
 * Now explicit and covered by the contract test.
 *
 * M1-05 (ADR-020): `consumeOne` (charge after the upstream call, after a
 * racy pre-flight read) is replaced by `reserveCredit` before the call and
 * `refundCredit` when the user gets no result. Grants are atomic too.
 */

import type { BillingBalance } from '@styleme/shared';
import { QUOTA } from '@styleme/shared';

import { redis as defaultRedis, type RedisLike } from './redis';

function todayUTC(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
}

function secondsUntilMidnightUTC(): number {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));
  return Math.ceil((next.getTime() - now.getTime()) / 1000);
}

const freeKey = (userId: string): string => `quota:free:${userId}:${todayUTC()}`;
const rewardedKey = (userId: string): string => `quota:rewarded:${userId}`;

/** Coerce a Redis value (string | number | null) to a non-negative integer. */
function toInt(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = typeof value === 'number' ? value : parseInt(String(value), 10);
  return Number.isFinite(n) ? n : 0;
}

export type CreditSource = 'free' | 'rewarded';

/**
 * A credit taken out of a pool before the paid upstream call (M1-05). Pass
 * it back to `refundCredit` if the user does not get a result. Opaque to
 * callers: it remembers the exact key, so a refund after midnight UTC goes
 * back to the day it was taken from, not into tomorrow's allowance.
 */
export interface CreditReservation {
  readonly source: CreditSource;
  readonly key: string;
}

export type ReserveResult =
  | { ok: true; reservation: CreditReservation; balance: BillingBalance }
  | { ok: false; balance: BillingBalance };

export interface QuotaService {
  getBalance(userId: string): Promise<BillingBalance>;
  reserveCredit(userId: string): Promise<ReserveResult>;
  refundCredit(reservation: CreditReservation): Promise<void>;
  grantRewarded(userId: string, amount?: number): Promise<BillingBalance>;
}

const REWARD_TTL_SECONDS = QUOTA.REWARD_TTL_DAYS * 24 * 3600;

export function createQuotaService(redis: RedisLike): QuotaService {
  async function getBalance(userId: string): Promise<BillingBalance> {
    const [usedFreeRaw, rewardedRaw, ttl] = await Promise.all([
      redis.get(freeKey(userId)),
      redis.get(rewardedKey(userId)),
      redis.ttl(freeKey(userId)),
    ]);

    const usedFree = toInt(usedFreeRaw);
    // Clamped: a reservation in flight can leave the counter at -1 for the
    // length of one round trip (see reserveCredit).
    const rewarded = Math.max(0, toInt(rewardedRaw));
    const freeResetInSeconds = ttl > 0 ? ttl : secondsUntilMidnightUTC();

    return {
      freeRemaining: Math.max(0, QUOTA.FREE_DAILY - usedFree),
      freeDaily: QUOTA.FREE_DAILY,
      rewarded,
      freeResetInSeconds,
    };
  }

  /**
   * Take one credit, free pool first, then rewarded (M1-05, SEC-07).
   *
   * Every decision is made on the value an atomic INCR/INCRBY returns, never
   * on a value read earlier, so N parallel requests can take at most the
   * credits that exist. Before this, a pre-flight read let 10 parallel
   * transforms through on 1 credit and charged after the upstream call.
   *
   * An over-shoot is undone with a second increment. Between the two, a
   * concurrent request can see the pool as fuller than it is and be refused
   * although a credit is about to come back: a false "no credits", never a
   * free generation.
   */
  async function reserveCredit(userId: string): Promise<ReserveResult> {
    const free = freeKey(userId);
    const used = await redis.incr(free);
    if (used === 1) {
      await redis.expire(free, secondsUntilMidnightUTC());
    }
    if (used <= QUOTA.FREE_DAILY) {
      return {
        ok: true,
        reservation: { source: 'free', key: free },
        balance: await getBalance(userId),
      };
    }
    await redis.incrby(free, -1);

    const rewarded = rewardedKey(userId);
    const left = await redis.incrby(rewarded, -1);
    if (left >= 0) {
      return {
        ok: true,
        reservation: { source: 'rewarded', key: rewarded },
        balance: await getBalance(userId),
      };
    }
    await redis.incrby(rewarded, 1);
    // The decrement may have created the key; never leave it without a TTL.
    if ((await redis.ttl(rewarded)) === -1) {
      await redis.expire(rewarded, REWARD_TTL_SECONDS);
    }
    return { ok: false, balance: await getBalance(userId) };
  }

  /** Give a reserved credit back: the user got no result for it. */
  async function refundCredit(reservation: CreditReservation): Promise<void> {
    if (reservation.source === 'free') {
      const used = await redis.incrby(reservation.key, -1);
      // The day's key expired before the refund and was recreated at -1:
      // drop it rather than leave a key with no TTL.
      if (used < 0) await redis.del(reservation.key);
      return;
    }
    await redis.incrby(reservation.key, 1);
    await redis.expire(reservation.key, REWARD_TTL_SECONDS);
  }

  /**
   * Grant rewarded credits, capped at MAX_REWARDED_BALANCE. Atomic: each
   * caller removes only its own share of any excess, so parallel grants
   * settle exactly at the cap (the old get-then-set lost updates).
   *
   * Caller (route handler) is responsible for verifying the ad session
   * (nonce contour) BEFORE invoking this — no verification here, this is
   * a low-level primitive.
   */
  async function grantRewarded(userId: string, amount = 1): Promise<BillingBalance> {
    const key = rewardedKey(userId);
    const next = await redis.incrby(key, amount);
    const excess = Math.min(amount, next - QUOTA.MAX_REWARDED_BALANCE);
    if (excess > 0) {
      await redis.incrby(key, -excess);
    }
    await redis.expire(key, REWARD_TTL_SECONDS);
    return getBalance(userId);
  }

  return { getBalance, reserveCredit, refundCredit, grantRewarded };
}

// ============================================================================
// Default (singleton-backed) instance — route handlers import these.
// ============================================================================

const defaultService = createQuotaService(defaultRedis);

export const getBalance = defaultService.getBalance;
export const reserveCredit = defaultService.reserveCredit;
export const refundCredit = defaultService.refundCredit;
export const grantRewarded = defaultService.grantRewarded;

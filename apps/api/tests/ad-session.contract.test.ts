/**
 * Dual-backend contract test for the ad-session lifecycle (LESSONS_LEARNED §9).
 *
 * WHY THIS EXISTS: the Upstash REST client auto-deserializes values on `get`
 * ("3" → number 3, JSON string → object), while the in-memory dev fallback
 * returns raw strings. This divergence shipped a production bug in Day 6.
 * This suite runs the IDENTICAL scenario set against BOTH backends.
 *
 * The Upstash half runs only when TEST_UPSTASH_REDIS_REST_URL /
 * TEST_UPSTASH_REDIS_REST_TOKEN are set: the dev database, shared with local
 * development (ADR-013). The suite refuses to load if the URL points at a
 * production host. Locally: apps/api/.env or the shell. In CI: repo secrets.
 * When absent, the Upstash half is skipped with a visible notice so a green
 * run without it is never mistaken for full coverage.
 *
 * Every Upstash key gets a per-run prefix (`test:<run-id>:`), so runs never
 * collide with local development or with each other, and afterAll deletes
 * exactly the keys under this run's prefix.
 */

import { randomUUID } from 'node:crypto';

import { Redis } from '@upstash/redis';
import { afterAll, describe, expect, it } from 'vitest';

import { AD_REWARDS, ERROR_CODES, QUOTA } from '@styleme/shared';
import { assertNoProductionHosts } from '@styleme/shared/env-guard';

import { createAdSessionService } from '../src/lib/ad-session';
import { createDailyCap, createIpCapService } from '../src/lib/daily-caps';
import { createQuotaService } from '../src/lib/quota';
import { InMemoryRedis, createUpstashRedis, type RedisLike } from '../src/lib/redis';
import { withKeyPrefix } from '../src/lib/redis-prefix';
import { createTransformRequests } from '../src/lib/transform-requests';

interface Backend {
  name: string;
  make: () => RedisLike;
  enabled: boolean;
}

const upstashUrl = process.env.TEST_UPSTASH_REDIS_REST_URL;
const upstashToken = process.env.TEST_UPSTASH_REDIS_REST_TOKEN;
const hasTestUpstash = Boolean(upstashUrl && upstashToken);

// Before any client exists: never run this suite against production.
assertNoProductionHosts({ TEST_UPSTASH_REDIS_REST_URL: upstashUrl });

const RUN_PREFIX = `test:${randomUUID()}:`;

const backends: Backend[] = [
  { name: 'in-memory', make: () => new InMemoryRedis(), enabled: true },
  {
    name: 'upstash',
    make: () => withKeyPrefix(createUpstashRedis(upstashUrl!, upstashToken!), RUN_PREFIX),
    enabled: hasTestUpstash,
  },
];

if (!hasTestUpstash) {
  // eslint-disable-next-line no-console
  console.warn(
    '\n⚠️  [contract] TEST_UPSTASH_REDIS_REST_URL/TOKEN not set — Upstash half SKIPPED. ' +
      'This run does NOT prove backend parity.\n',
  );
}

/** Deletes every key under this run's prefix; returns how many were deleted. */
async function deleteRunKeys(raw: Redis): Promise<number> {
  let deleted = 0;
  let cursor: string | number = 0;
  do {
    const [next, keys]: [string | number, string[]] = await raw.scan(cursor, {
      match: `${RUN_PREFIX}*`,
      count: 100,
    });
    if (keys.length > 0) deleted += await raw.del(...keys);
    cursor = next;
  } while (String(cursor) !== '0');
  return deleted;
}

afterAll(async () => {
  if (!hasTestUpstash) return;
  const raw = new Redis({ url: upstashUrl!, token: upstashToken! });
  const deleted = await deleteRunKeys(raw);
  // eslint-disable-next-line no-console
  console.info(`[contract] cleaned up ${deleted} key(s) under ${RUN_PREFIX}`);
  expect(await deleteRunKeys(raw)).toBe(0);
});

/**
 * Clock controller: lets us "watch the ad" instantly. The service takes an
 * injectable `now` — we advance it past MIN_WATCH_SECONDS instead of
 * sleeping 15 real seconds per test.
 */
function makeClock(): { now: () => number; advanceSeconds: (s: number) => void } {
  let offset = 0;
  return {
    now: () => Date.now() + offset,
    advanceSeconds: (s: number) => {
      offset += s * 1000;
    },
  };
}

for (const backend of backends) {
  describe.skipIf(!backend.enabled)(`ad-session contract [${backend.name}]`, () => {
    it('happy path: issue → wait min watch → claim succeeds exactly once', async () => {
      const redis = backend.make();
      const clock = makeClock();
      const svc = createAdSessionService(redis, clock.now);
      const userId = `test-${randomUUID()}`;

      const issued = await svc.issueAdSession(userId);
      expect(issued.ok).toBe(true);
      if (!issued.ok) return;
      expect(issued.minWatchSeconds).toBe(AD_REWARDS.MIN_WATCH_SECONDS);
      expect(issued.viewsRemainingToday).toBe(AD_REWARDS.MAX_VIEWS_PER_DAY - 1);

      clock.advanceSeconds(AD_REWARDS.MIN_WATCH_SECONDS + 1);

      const first = await svc.claimAdSession(userId, issued.nonce);
      expect(first).toMatchObject({ ok: true });

      // Replay of the same nonce must be rejected (atomic burn).
      const replay = await svc.claimAdSession(userId, issued.nonce);
      expect(replay).toEqual({ ok: false, reason: 'invalid' });
    });

    it('rejects claims before minimum watch time, then accepts after', async () => {
      const redis = backend.make();
      const clock = makeClock();
      const svc = createAdSessionService(redis, clock.now);
      const userId = `test-${randomUUID()}`;

      const issued = await svc.issueAdSession(userId);
      expect(issued.ok).toBe(true);
      if (!issued.ok) return;

      clock.advanceSeconds(AD_REWARDS.MIN_WATCH_SECONDS - 2);
      const early = await svc.claimAdSession(userId, issued.nonce);
      expect(early).toEqual({ ok: false, reason: 'too-early' });

      // Nonce must survive the early attempt so an honest client can retry.
      clock.advanceSeconds(3);
      const later = await svc.claimAdSession(userId, issued.nonce);
      expect(later).toMatchObject({ ok: true });
    });

    it('rejects cross-user replay (nonce bound to issuing user)', async () => {
      const redis = backend.make();
      const clock = makeClock();
      const svc = createAdSessionService(redis, clock.now);
      const alice = `test-${randomUUID()}`;
      const mallory = `test-${randomUUID()}`;

      const issued = await svc.issueAdSession(alice);
      expect(issued.ok).toBe(true);
      if (!issued.ok) return;

      clock.advanceSeconds(AD_REWARDS.MIN_WATCH_SECONDS + 1);
      const stolen = await svc.claimAdSession(mallory, issued.nonce);
      expect(stolen).toEqual({ ok: false, reason: 'invalid' });

      // And the rightful owner can still claim.
      const own = await svc.claimAdSession(alice, issued.nonce);
      expect(own).toMatchObject({ ok: true });
    });

    it('rejects fabricated nonces', async () => {
      const redis = backend.make();
      const svc = createAdSessionService(redis);
      const result = await svc.claimAdSession(`test-${randomUUID()}`, randomUUID());
      expect(result).toEqual({ ok: false, reason: 'invalid' });
    });

    it('enforces the daily cap at issue AND at claim (counter round-trips as number)', async () => {
      const redis = backend.make();
      const clock = makeClock();
      const svc = createAdSessionService(redis, clock.now);
      const userId = `test-${randomUUID()}`;

      // Burn through the full daily allowance. This exercises the counter
      // round-trip N times — on Upstash, incr returns numbers and get
      // returns auto-deserialized numbers; on in-memory, strings. toInt
      // parity is exactly what this loop proves.
      for (let i = 0; i < AD_REWARDS.MAX_VIEWS_PER_DAY; i += 1) {
        const issued = await svc.issueAdSession(userId);
        expect(issued.ok).toBe(true);
        if (!issued.ok) return;
        clock.advanceSeconds(AD_REWARDS.MIN_WATCH_SECONDS + 1);
        const claimed = await svc.claimAdSession(userId, issued.nonce);
        expect(claimed).toMatchObject({ ok: true });
      }

      // Cap at issue.
      const overIssue = await svc.issueAdSession(userId);
      expect(overIssue).toEqual({ ok: false, reason: 'cap' });
    });

    it('nonce payload round-trips as a flat string on this backend (regression: JSON auto-deserialization)', async () => {
      // Direct storage-level probe: had Day 6 stored JSON, Upstash `get`
      // would return an object here and the equality below would fail.
      const redis = backend.make();
      const key = `ad:nonce:${randomUUID()}`;
      const payload = `test-${randomUUID()}|${Date.now()}`;
      await redis.set(key, payload, { ex: 60 });
      const raw = await redis.get(key);
      expect(typeof raw).toBe('string');
      expect(raw).toBe(payload);
      await redis.del(key);
    });

    it('caps parallel claims at MAX_VIEWS_PER_DAY (regression: 30/30 passed a cap of 10)', async () => {
      const redis = backend.make();
      const clock = makeClock();
      const svc = createAdSessionService(redis, clock.now);
      const userId = `test-${randomUUID()}`;

      const nonces: string[] = [];
      for (let i = 0; i < AD_REWARDS.MAX_SESSIONS_PER_DAY; i += 1) {
        const issued = await svc.issueAdSession(userId);
        if (issued.ok) nonces.push(issued.nonce);
      }
      expect(nonces).toHaveLength(AD_REWARDS.MAX_SESSIONS_PER_DAY);
      clock.advanceSeconds(AD_REWARDS.MIN_WATCH_SECONDS + 1);

      const claims = await Promise.all(nonces.map((n) => svc.claimAdSession(userId, n)));

      expect(claims.filter((c) => c.ok)).toHaveLength(AD_REWARDS.MAX_VIEWS_PER_DAY);
      expect(claims.filter((c) => !c.ok && c.reason === 'cap')).toHaveLength(
        AD_REWARDS.MAX_SESSIONS_PER_DAY - AD_REWARDS.MAX_VIEWS_PER_DAY,
      );
    });

    it('caps sessions started per day at MAX_SESSIONS_PER_DAY', async () => {
      const redis = backend.make();
      const svc = createAdSessionService(redis);
      const userId = `test-${randomUUID()}`;

      for (let i = 0; i < AD_REWARDS.MAX_SESSIONS_PER_DAY; i += 1) {
        expect((await svc.issueAdSession(userId)).ok).toBe(true);
      }
      expect(await svc.issueAdSession(userId)).toEqual({ ok: false, reason: 'cap' });
    });

    it('parallel claims of ONE nonce succeed exactly once and count one view', async () => {
      const redis = backend.make();
      const clock = makeClock();
      const svc = createAdSessionService(redis, clock.now);
      const userId = `test-${randomUUID()}`;

      const issued = await svc.issueAdSession(userId);
      if (!issued.ok) throw new Error('issue failed');
      clock.advanceSeconds(AD_REWARDS.MIN_WATCH_SECONDS + 1);

      const claims = await Promise.all(
        Array.from({ length: 5 }, () => svc.claimAdSession(userId, issued.nonce)),
      );

      expect(claims.filter((c) => c.ok)).toHaveLength(1);
      const next = await svc.issueAdSession(userId);
      expect(next.ok && next.viewsRemainingToday).toBe(AD_REWARDS.MAX_VIEWS_PER_DAY - 2);
    });

    it('undo gives the view and the nonce back for a retry', async () => {
      const redis = backend.make();
      const clock = makeClock();
      const svc = createAdSessionService(redis, clock.now);
      const userId = `test-${randomUUID()}`;

      const issued = await svc.issueAdSession(userId);
      if (!issued.ok) throw new Error('issue failed');
      clock.advanceSeconds(AD_REWARDS.MIN_WATCH_SECONDS + 1);

      const first = await svc.claimAdSession(userId, issued.nonce);
      if (!first.ok) throw new Error('claim failed');
      await first.undo();

      const retry = await svc.claimAdSession(userId, issued.nonce);
      expect(retry).toMatchObject({ ok: true });
      const next = await svc.issueAdSession(userId);
      expect(next.ok && next.viewsRemainingToday).toBe(AD_REWARDS.MAX_VIEWS_PER_DAY - 2);
    });
  });

  describe.skipIf(!backend.enabled)(`quota contract [${backend.name}]`, () => {
    it('free pool: reserve down to zero, then refuse', async () => {
      const redis = backend.make();
      const quota = createQuotaService(redis);
      const userId = `test-${randomUUID()}`;

      const initial = await quota.getBalance(userId);
      expect(initial.freeRemaining).toBe(QUOTA.FREE_DAILY);
      expect(initial.rewarded).toBe(0);

      for (let i = 1; i <= QUOTA.FREE_DAILY; i += 1) {
        const r = await quota.reserveCredit(userId);
        expect(r.ok).toBe(true);
        if (r.ok) {
          expect(r.reservation.source).toBe('free');
          expect(r.balance.freeRemaining).toBe(QUOTA.FREE_DAILY - i);
        }
      }

      const exhausted = await quota.reserveCredit(userId);
      expect(exhausted.ok).toBe(false);
      expect(exhausted.balance).toMatchObject({ freeRemaining: 0, rewarded: 0 });
    });

    it('rewarded pool: grant, cap at MAX_REWARDED_BALANCE, reserve after free exhausted', async () => {
      const redis = backend.make();
      const quota = createQuotaService(redis);
      const userId = `test-${randomUUID()}`;

      // Over-grant: must clamp at cap. Also exercises the numeric
      // round-trip that previously relied on parseInt(number) luck.
      const b1 = await quota.grantRewarded(userId, 3);
      expect(b1.rewarded).toBe(3);
      const b2 = await quota.grantRewarded(userId, 1000);
      expect(b2.rewarded).toBe(QUOTA.MAX_REWARDED_BALANCE);

      // Exhaust free first (consumption order), then rewarded kicks in.
      for (let i = 0; i < QUOTA.FREE_DAILY; i += 1) {
        const r = await quota.reserveCredit(userId);
        expect(r.ok && r.reservation.source === 'free').toBe(true);
      }
      const fromRewarded = await quota.reserveCredit(userId);
      expect(fromRewarded.ok).toBe(true);
      if (fromRewarded.ok) {
        expect(fromRewarded.reservation.source).toBe('rewarded');
        expect(fromRewarded.balance.rewarded).toBe(QUOTA.MAX_REWARDED_BALANCE - 1);
      }
    });

    it('parallel reservations take exactly the credits that exist (regression: 9/10 unbilled)', async () => {
      const redis = backend.make();
      const quota = createQuotaService(redis);
      const userId = `test-${randomUUID()}`;
      await quota.grantRewarded(userId, 2);
      const credits = QUOTA.FREE_DAILY + 2;

      const results = await Promise.all(Array.from({ length: 12 }, () => quota.reserveCredit(userId)));

      expect(results.filter((r) => r.ok)).toHaveLength(credits);
      const balance = await quota.getBalance(userId);
      expect(balance).toMatchObject({ freeRemaining: 0, rewarded: 0 });
      // The refused requests left no negative residue behind.
      expect(toNumber(await redis.get(`quota:rewarded:${userId}`))).toBe(0);
    });

    it('refund returns a credit to the pool it came from', async () => {
      const redis = backend.make();
      const quota = createQuotaService(redis);
      const userId = `test-${randomUUID()}`;
      await quota.grantRewarded(userId, 1);

      const taken = [];
      for (let i = 0; i <= QUOTA.FREE_DAILY; i += 1) {
        const r = await quota.reserveCredit(userId);
        if (!r.ok) throw new Error('reserve failed');
        taken.push(r.reservation);
      }
      expect(await quota.getBalance(userId)).toMatchObject({ freeRemaining: 0, rewarded: 0 });

      await quota.refundCredit(taken[0]!);
      await quota.refundCredit(taken[QUOTA.FREE_DAILY]!);

      expect(await quota.getBalance(userId)).toMatchObject({ freeRemaining: 1, rewarded: 1 });
      expect(await redis.ttl(`quota:rewarded:${userId}`)).toBeGreaterThan(0);
    });

    it('parallel grants settle exactly at MAX_REWARDED_BALANCE', async () => {
      const redis = backend.make();
      const quota = createQuotaService(redis);
      const userId = `test-${randomUUID()}`;
      await quota.grantRewarded(userId, QUOTA.MAX_REWARDED_BALANCE - 2);

      await Promise.all(Array.from({ length: 6 }, () => quota.grantRewarded(userId, 1)));

      expect((await quota.getBalance(userId)).rewarded).toBe(QUOTA.MAX_REWARDED_BALANCE);
    });
  });

  describe.skipIf(!backend.enabled)(`ip cap contract [${backend.name}]`, () => {
    it('parallel reservations from one network stop at the cap; release frees a slot', async () => {
      const redis = backend.make();
      const cap = createIpCapService(redis, 4);
      const ip = `203.0.113.${Math.floor(Math.random() * 250)}`;
      // A per-test bucket: IPv6 under a random /64.
      const v6 = `2001:db8:${Math.floor(Math.random() * 0xffff).toString(16)}:1::`;

      const results = await Promise.all(Array.from({ length: 9 }, (_, i) => cap.reserve(`${v6}${i + 1}`)));

      const ok = results.filter((r) => r.ok);
      expect(ok).toHaveLength(4);
      const refused = results.find((r) => !r.ok);
      expect(refused && !refused.ok && refused.resetInSeconds).toBeGreaterThan(0);

      const first = ok[0]!;
      if (!first.ok) throw new Error('unreachable');
      await cap.release(first.slot);
      expect((await cap.reserve(`${v6}abcd`)).ok).toBe(true);
      expect((await cap.reserve(`${v6}abce`)).ok).toBe(false);

      // An IPv4 network has its own bucket.
      expect((await cap.reserve(ip)).ok).toBe(true);
    });

    it('a cap of 0 refuses everything (kill switch)', async () => {
      const off = createDailyCap(backend.make(), `global-${randomUUID()}`, 0);
      expect((await off.reserve('all')).ok).toBe(false);
      expect((await off.reserve('all')).ok).toBe(false);
    });

    it('incrby keeps the TTL and round-trips as a number', async () => {
      const redis = backend.make();
      const key = `probe:${randomUUID()}`;
      await redis.incr(key);
      await redis.expire(key, 60);
      expect(await redis.incrby(key, 4)).toBe(5);
      expect(await redis.incrby(key, -2)).toBe(3);
      expect(toNumber(await redis.get(key))).toBe(3);
      expect(await redis.ttl(key)).toBeGreaterThan(0);
      expect(await redis.incrby(`probe:${randomUUID()}`, -1)).toBe(-1);
    });
  });

  describe.skipIf(!backend.enabled)(`transform request contract [${backend.name}]`, () => {
    it('set nx: claims once, null on the second claim (M2-06)', async () => {
      const redis = backend.make();
      const key = `probe:${randomUUID()}`;
      expect(await redis.set(key, 'pending', { nx: true, ex: 60 })).not.toBeNull();
      expect(await redis.set(key, 'pending', { nx: true, ex: 60 })).toBeNull();
      expect(await redis.ttl(key)).toBeGreaterThan(0);
    });

    it('states round-trip as flat strings on both backends', async () => {
      const svc = createTransformRequests(backend.make(), 60);
      const userId = `test-${randomUUID()}`;
      const id = randomUUID();

      expect(await svc.claim(userId, id)).toBe(true);
      expect(await svc.claim(userId, id)).toBe(false);
      expect(await svc.read(userId, id)).toEqual({ state: 'pending' });
      await svc.finish(userId, id, { ok: false, code: ERROR_CODES.UPSTREAM_FAILED });
      expect(await svc.read(userId, id)).toEqual({ state: 'failed', code: ERROR_CODES.UPSTREAM_FAILED });
      await svc.finish(userId, id, { ok: true });
      expect(await svc.read(userId, id)).toEqual({ state: 'done' });
    });
  });
}

/** Upstash returns numbers, in-memory returns strings. */
function toNumber(value: unknown): number {
  return typeof value === 'number' ? value : Number(value ?? 0);
}

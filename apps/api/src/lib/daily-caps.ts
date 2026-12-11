/**
 * Daily generation caps: per client network (M1-05, ADR-020) and global,
 * across all users (M2-00, ADR-021). Both count generations per UTC day and
 * are reserved before the paid upstream call, like credits.
 *
 * ── Per-network cap (SEC-01) ──
 *
 * The per-user quota counts per Supabase user, and anonymous users are free
 * to mint: clearing site data, a private window or a script against the
 * public anon endpoint each give a fresh allowance. This cap counts every
 * generation from one client network per UTC day, whoever the user is, so
 * identity rotation from one place stops multiplying spend.
 *
 * A slot is reserved before the paid upstream call and released only when
 * that call did not happen or failed: the cap counts money spent, not
 * results delivered.
 *
 * IPv6 is counted per /64. One subscriber usually gets a whole /64 (2^64
 * addresses), so counting per address would give a script unlimited fresh
 * buckets.
 *
 * ── Global cap (M2-00, decision D-3) ──
 *
 * One counter for the whole service: the daily budget breaker. When it is
 * full, every generation is refused until midnight UTC ("today's free
 * capacity is used up"). 0 turns generation off entirely: a kill switch
 * that needs an env change, not a new Replicate token.
 *
 * Keys: `cap:ip:{bucket}:{yyyymmdd}` and `cap:global:all:{yyyymmdd}`,
 * expiring at the next UTC midnight.
 */

import { isIPv4, isIPv6 } from 'node:net';

import { RATE_LIMITS } from '@styleme/shared';

import { env } from '../env';
import { redis as defaultRedis, type RedisLike } from './redis';

function todayUTC(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(
    d.getUTCDate(),
  ).padStart(2, '0')}`;
}

export function secondsUntilMidnightUTC(): number {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return Math.ceil((next.getTime() - now.getTime()) / 1000);
}

/** Expands an IPv6 address to its eight hextets, lowercase, no zone id. */
function ipv6Hextets(ip: string): string[] | null {
  const bare = ip.split('%')[0]!.toLowerCase();
  // A trailing dotted IPv4 (::ffff:1.2.3.4, 64:ff9b::1.2.3.4) is two hextets.
  const dotted = bare.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  let text = bare;
  if (dotted) {
    const octets = dotted[2]!.split('.').map(Number);
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    text = `${dotted[1]}${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  return [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail].map(
    (h) => h.replace(/^0+(?=.)/, ''),
  );
}

/**
 * The counting bucket for a client address: IPv4 as is (IPv4-mapped IPv6
 * included), IPv6 as its /64 prefix. Anything else is kept verbatim, so a
 * malformed address still gets a bucket of its own rather than none.
 */
export function ipBucket(ip: string): string {
  if (isIPv4(ip)) return ip;
  if (!isIPv6(ip)) return ip;
  const hextets = ipv6Hextets(ip);
  if (!hextets) return ip;
  if (hextets.slice(0, 5).every((h) => h === '0') && hextets[5] === 'ffff') {
    const n = (i: number): number => parseInt(hextets[i]!, 16);
    return [n(6) >> 8, n(6) & 255, n(7) >> 8, n(7) & 255].join('.');
  }
  return `${hextets.slice(0, 4).join(':')}::/64`;
}

/** A taken slot; release it only if the upstream call did not happen. */
export interface CapSlot {
  readonly key: string;
}

export type CapReserveResult =
  | { ok: true; slot: CapSlot; used: number }
  | { ok: false; resetInSeconds: number };

export interface DailyCap {
  /** Take one slot of `id`'s counter for today. */
  reserve(id: string): Promise<CapReserveResult>;
  release(slot: CapSlot): Promise<void>;
}

/** A per-UTC-day counter family `cap:{name}:{id}:{day}` limited to `cap`. */
export function createDailyCap(redis: RedisLike, name: string, cap: number): DailyCap {
  async function reserve(id: string): Promise<CapReserveResult> {
    const key = `cap:${name}:${id}:${todayUTC()}`;
    // Decided on INCR's own return value: atomic under parallel requests.
    const used = await redis.incr(key);
    if (used === 1) {
      await redis.expire(key, secondsUntilMidnightUTC());
    }
    if (used <= cap) {
      return { ok: true, slot: { key }, used };
    }
    await redis.incrby(key, -1);
    return { ok: false, resetInSeconds: secondsUntilMidnightUTC() };
  }

  async function release(slot: CapSlot): Promise<void> {
    const used = await redis.incrby(slot.key, -1);
    // Released after midnight: the day's key had expired and came back at -1.
    if (used < 0) await redis.del(slot.key);
  }

  return { reserve, release };
}

/** The per-network cap, keyed by ipBucket(ip). */
export function createIpCapService(redis: RedisLike, cap: number): DailyCap {
  const inner = createDailyCap(redis, 'ip', cap);
  return { reserve: (ip) => inner.reserve(ipBucket(ip)), release: inner.release };
}

// ============================================================================
// Default (singleton-backed) instances — route handlers import these.
// ============================================================================

/** TRANSFORM_PER_IP_PER_DAY from the environment, else the shared default. */
export const IP_DAILY_CAP = env.TRANSFORM_PER_IP_PER_DAY ?? RATE_LIMITS.TRANSFORM_PER_IP_PER_DAY;
/** TRANSFORM_GLOBAL_PER_DAY from the environment, else the shared default. */
export const GLOBAL_DAILY_CAP = env.TRANSFORM_GLOBAL_PER_DAY ?? RATE_LIMITS.TRANSFORM_GLOBAL_PER_DAY;

const ipService = createIpCapService(defaultRedis, IP_DAILY_CAP);
const globalService = createDailyCap(defaultRedis, 'global', GLOBAL_DAILY_CAP);

export const reserveIpSlot = ipService.reserve;
export const releaseIpSlot = ipService.release;
export const reserveGlobalSlot = (): Promise<CapReserveResult> => globalService.reserve('all');
export const releaseGlobalSlot = globalService.release;

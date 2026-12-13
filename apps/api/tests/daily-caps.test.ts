/**
 * M1-05: the counting bucket of a client address. IPv6 counts per /64, so a
 * subscriber cannot walk its own prefix for fresh buckets.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/env', () => ({ env: {}, hasUpstash: false, redisKeyPrefix: '' }));
vi.mock('../src/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));

import { ipBucket } from '../src/lib/daily-caps';

describe('ipBucket', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['::ffff:cb00:7107', '203.0.113.7'],
    ['2001:db8:1:2:aaaa:bbbb:cccc:dddd', '2001:db8:1:2::/64'],
    ['2001:db8:1:2::1', '2001:db8:1:2::/64'],
    ['2001:0DB8:0001:0002:0000:0000:0000:0001', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['64:ff9b::203.0.113.7', '64:ff9b:0:0::/64'],
    ['unknown', 'unknown'],
  ])('%s → %s', (ip, bucket) => {
    expect(ipBucket(ip)).toBe(bucket);
  });

  it('puts two addresses of one /64 in one bucket, and of two /64s in two', () => {
    expect(ipBucket('2001:db8:a:b::1')).toBe(ipBucket('2001:db8:a:b:ffff:1:2:3'));
    expect(ipBucket('2001:db8:a:b::1')).not.toBe(ipBucket('2001:db8:a:c::1'));
  });
});

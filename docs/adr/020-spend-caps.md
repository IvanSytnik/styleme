# ADR-020: Spend caps: atomic credits, per-network daily cap, ads off by default

Date: 2026-12-11
Status: Accepted

## Context

Every generation costs real money (~$0.04 on Replicate). The revision of
2026-10-31 found that nothing bounded that spend (SEC-01), and proved it:

- **Quota race (SEC-07).** The transform read the balance before the
  ~15–30 s model call and charged after it. Ten parallel requests with one
  credit left all passed the read: 9 of 10 generations went unbilled.
- **Ad-cap race (SEC-01).** `claimAdSession` checked the day's view count,
  then incremented it. 30 of 30 parallel claims passed a cap of 10.
  `grantRewarded` was get-then-set and lost updates.
- **Identity rotation (F-09, D3).** The quota is per Supabase user, and
  anonymous users are free to mint: clearing site data, a private window,
  or a script against the public anon endpoint each give a fresh 3/day.
  The only throttle on new identities was Supabase's own anon sign-in limit
  (30/h per IP by default), worth ~$84/day per IP at free credits alone.
- **Ad endpoints live while ads are off (SEC-02).** The web app shows no
  ads in production, but `ad-session` / `grant-reward` answered anyone with
  a session token: +10 credits per user per day by script.
- **`trust proxy = 1` unverified (SEC-08).** Render's edge sits in front of
  the api; if `req.ip` resolves to an edge address, every per-IP limit is
  one shared bucket.

The global daily budget breaker is a separate item (M2-00, decision D-3).

## Decision

### D1. Reserve before the paid call, refund when the user gets nothing

`reserveCredit` takes a credit before the upstream call; `refundCredit`
gives it back whenever the request fails. Every decision is made on the
value an atomic `INCR`/`INCRBY` returns, never on an earlier read:

- free pool: `INCR`; over `FREE_DAILY` → `INCRBY -1`, try rewarded;
- rewarded pool: `INCRBY -1`; below 0 → `INCRBY +1`, no credit;
- grant: `INCRBY +amount`, then each caller removes only its own share of
  any excess over `MAX_REWARDED_BALANCE`.

An over-shoot is undone by a second command, so between the two a
concurrent request can see the pool fuller than it is and be refused: a
false "no credits", never a free generation. A reservation remembers its
exact key, so a refund after midnight UTC goes back to the day it came from.

`RedisLike` gained `incrby`. No Lua: the in-memory backend would need a
second implementation of every script, and the dual-backend contract test
(ADR-011) already proves `INCR`/`INCRBY` parity.

### D2. Per-network daily cap

`RATE_LIMITS.TRANSFORM_PER_IP_PER_DAY` = 30 generations per client network
per UTC day, all users together; the api env `TRANSFORM_PER_IP_PER_DAY`
overrides it (e.g. 1 to prove it on prod). IPv6 counts per /64: one
subscriber usually holds a whole /64, so per-address counting would give a
script unlimited buckets. IPv4-mapped IPv6 counts as the IPv4 address.

The slot is reserved after the credit and released only if the upstream
call never succeeded: the cap counts money spent, not results delivered.
Over the cap: `429 DAILY_LIMIT_REACHED` with `details.retryAfterSeconds`
and `Retry-After` (seconds to midnight UTC), and the user's credit is
refunded. Events: `quota_hit` with `props.scope` = `user` or `ip` (no new
event name, so no migration).

The web shows its own title, body and reset time for it, in four locales.
No retry button, no "watch ad" affordance: neither would help.

Trade-off: people behind one NAT (office, event, mobile carrier CGNAT)
share 30 a day. Acceptable for a friends beta; raise it via env if real
testers hit it (watch `quota_hit` with `scope: ip`).

### D3. Ad sessions: atomic cap, bounded nonces, no lost rewards

- A claim takes its view with `INCR` and decides on the returned value;
  over the cap or a lost burn gives the view back.
- `AD_REWARDS.MAX_SESSIONS_PER_DAY` = 20 bounds how many nonces a user can
  start per day (and so hold for a parallel claim).
- A successful claim carries `undo`. If the grant fails after the nonce was
  burned, the route calls it: the view and the nonce (with its remaining
  lifetime) come back, so the client can claim the watched ad again.

### D4. `ADS_ENABLED`, off by default in production

The api env `ADS_ENABLED` (`0/1/true/false`). Unset means on outside
production and off in production. When off, `ad-session` and
`grant-reward` answer `404 NOT_FOUND` before auth. M1-16 (house ad) must
set `ADS_ENABLED=1` on the api together with the web provider.

### D5. Redis failures on billing are 503

`failClosed(op)` turns a non-HttpError failure of a Redis-backed operation
into `503 SERVICE_UNAVAILABLE` (with `Retry-After`), the error kept as
cause. Used for the reservations and every billing route; before this,
`GET /api/billing/balance` answered a Redis outage with a bare 500.

### D6. `TRUST_PROXY_HOPS`

`app.set('trust proxy', env.TRUST_PROXY_HOPS)`, default 1, range 0–5. Each
reserved slot logs `[caps] ip slot` at info with `ipBucket`, the slot count
and `forwardedHops` (entries in `X-Forwarded-For`). If every user shows the
same `ipBucket`, or it is a Render/Cloudflare address, raise the hop count.
Logging the address bucket is personal data in logs; Render's log retention
is short, and the Datenschutz (M1-10) must mention server logs anyway.

## Not done here

- **Turnstile on anonymous sign-in** (M1-05's last part): needs a
  Cloudflare site key and Supabase's captcha setting switched on in the
  dashboard, and the CSP widened for `challenges.cloudflare.com`. With D2
  in place it adds a second wall, not the first one.
- Global daily budget breaker: M2-00.
- Lowering Supabase's anon sign-in rate limit, a Replicate account spend
  limit: dashboard settings, owner's checks.

## Consequences

- Credits are charged when the generation starts, not when it ends. The
  balance a client sees during a generation already excludes it.
- A crash between the two commands of an over-shoot leaves a counter one
  off (a rewarded key at −1 costs that user one future credit; the free
  key heals at midnight). Accepted: two round trips, no Lua.
- Contract tests prove every race on both backends: parallel reservations
  take exactly the credits that exist, parallel claims stop at the cap,
  parallel grants settle at the maximum, the network cap stops parallel
  users. Each was proven by breaking.

# ADR-021: Global daily budget breaker

Date: 2026-12-11
Status: Accepted

## Context

ADR-020 bounds spend per user and per client network. Nothing bounded the
total: a viral spike, or many networks at once, still turns into an open
bill. Decision D-3 (2026-11-01): a global daily breaker ships before the
first TikTok video (M2-00); until then the Replicate account spend limit is
the only backstop. The revision's suggested value: about 300 generations a
day (≈ $11.70 at $0.039), adjusted on data. The audit also noted there was
no kill switch short of rotating the Replicate token and redeploying.

## Decision

1. **A third reservation.** After the credit and the network slot, the
   transform reserves a slot of one service-wide counter,
   `cap:global:all:{yyyymmdd}` (expires at midnight UTC), with the same
   atomic INCR / INCRBY-undo pattern (`createDailyCap` in
   `lib/daily-caps.ts`, shared with the network cap). Released like the
   network slot: only if the upstream call never succeeded. The breaker
   counts generations, not cents: the decision was phrased that way, and
   cost per generation will change with the model (M1-02).
2. **Value from config.** `RATE_LIMITS.TRANSFORM_GLOBAL_PER_DAY` = 300;
   the api env `TRANSFORM_GLOBAL_PER_DAY` overrides it, without a code
   change. `0` refuses every generation: the kill switch.
3. **429 `CAPACITY_REACHED`**, `details.retryAfterSeconds` and
   `Retry-After` until midnight UTC; the user's credit and network slot are
   refunded. 429, not 503: it is an expected state, and every 5xx is
   logged at error level and becomes a Sentry event, which would turn a
   full day into hundreds of alerts. Each refusal logs one warn line
   (`[caps] global daily cap reached`) and records `quota_hit` with
   `scope: global`.
4. **Web**: its own title, body ("your credits are safe") and reset time in
   four locales, no retry, no watch-ad affordance.

## Proof on production (owner)

Set `TRANSFORM_GLOBAL_PER_DAY=1` on Render, generate twice (second must
show "Today's free capacity is used up"), then unset it. The counter key
keeps the day's count, so the first test generation also counts toward the
real limit that day.

## Consequences

- Viral traffic beyond the budget becomes "capacity used up" for most
  visitors (ROADMAP §4 entry gate): acceptable only as a deliberate
  waitlist; raise the value or lower the cost first.
- One hot Redis key takes an INCR per generation: trivial at this scale.
- The Replicate account spend limit stays as the backstop against a bug in
  this code.

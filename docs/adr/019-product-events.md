# ADR-019: First-party product events

Date: 2026-12-04
Status: Accepted

## Context

The beta exists to learn (audit OPS-04): how many visitors upload, how
many generations succeed or fail and why, who hits the quota, whether
results get downloaded or shared, and which source (`?ref=`) brought them.
Decision D-12.a: an own minimal `events` table instead of a hosted
analytics product, so there is no new data processor to disclose. Error
monitoring (the other half of M1-11) is Sentry, ADR-016.

## Decision

### D1. One table, fixed vocabulary

`public.events` (migration `20261204000200_events.sql`): `created_at`,
`user_id` (the pseudonymous Supabase user, cascade-deleted with it),
`name`, `ref`, `locale`, `props jsonb`. Names are fixed by a CHECK
constraint and `@styleme/shared` (`CLIENT_EVENT_NAMES`,
`SERVER_EVENT_NAMES`). No IP, user agent, prompt or image is stored. RLS
on, no policies: only the api's service role touches it.

### D2. The api records what it knows; the client only what it alone sees

- api: `quota_hit`, `generate_start`, `generate_ok` (`mode`, `ms`,
  `stored`), `generate_fail` (`mode`, error `code`), from the transform
  route. A browser can't inflate these numbers.
- web via `POST /api/events` (auth required, per-IP rate limit):
  `visit`, `upload` (`source`: file / drop / camera / native_camera),
  `download` and `share` (`from`: result / history). `clientEventSchema`
  is a strict discriminated union: unknown names, extra fields or bad
  values are a 400 and nothing is stored.

### D3. Never in the user's way

Recording is fire-and-forget on both sides: the endpoint answers 202
before the insert, `recordEvent` never rejects and logs failures at warn
(no Sentry event per dropped row), and `track()` swallows errors. A
missing table (migration not yet applied) only drops events.

### D4. Attribution without storage

The landing `?ref=` is read once per page load and kept in memory; every
event of that page load carries it. Nothing is written to cookies or
local storage. A funnel by source (M2-07) joins a user's later events to
the `ref` of their first `visit`.

### D5. Retention and deletion

Events are deleted after `LIMITS.EVENT_RETENTION_DAYS` (90) by the api's
retention sweep, with "delete all my data", and with the auth user.

## Alternatives considered

- **PostHog EU / Plausible.** Richer dashboards, but a new processor in
  the privacy policy, a third-party script under the CSP, and likely a
  consent banner. Revisit if SQL over `events` stops being enough.
- **Client sends every event.** Simpler, but generation and quota numbers
  would then be forgeable and lost whenever the tab closes mid-request.

## Consequences

- Deploy order: apply `20261204000200_events.sql`, then the api.
- The privacy policy (M1-10) must describe this log, its fields and the
  90-day retention.
- `NEXT_PUBLIC_FEEDBACK_URL` (a form URL, not a personal address) turns on
  the Feedback links in the header, menu and result screen.

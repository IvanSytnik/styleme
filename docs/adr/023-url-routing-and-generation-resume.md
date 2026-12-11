# ADR-023: URL routing and generation resume

Date: 2026-12-11
Status: Accepted

## Context

Every screen lived behind one Zustand `screen` field on a single page
(F-31, FEAT-08). A reload during a generation dropped the user on the
upload screen while the server finished, charged a credit and billed
Replicate for a result the user never saw. Back left the app. The
transform belonged to `ProcessingScreen`'s `useMutation`, so leaving that
screen (History, brand) still forced a jump to the result when it landed,
and a locale switch, which remounts the whole `[locale]` tree, could fire a
second paid generation (UX-04). The `useRef` guard from Day 7 hotfix #7 only
covered Strict Mode, and the API had no request idempotency.

## Decision

1. **Screens are routes** under `app/[locale]/(app)/`: `/` upload,
   `/style` catalog, `/generating/:id`, `/result/:id`, `/history`,
   `/history/:id` (`lib/routes.ts`). Navigation goes through next-intl's
   `createNavigation` (`i18n/navigation.ts`). The store keeps only the
   draft: photo, reference photo, mode, style, prompt. Private screens are
   `noindex`.
2. **The photo is still never persisted.** `/style` without a photo in
   memory redirects to `/`. A result opened after a reload shows the "after"
   image alone and offers no "Try another style".
3. **The client picks a request id** (UUID) for each transform and sends it
   as `requestId`. The API:
   - claims it with `SET NX` (`txreq:{userId}:{id}`, TTL
     `LIMITS.TRANSFORM_REQUEST_TTL_SECONDS` = 1 h) before reserving a
     credit. A repeat answers 409 `DUPLICATE_REQUEST` and changes nothing.
   - uses it as the generation's id.
   - records the outcome under it as a flat string: `pending`, `done`,
     `failed:{CODE}` (LESSONS_LEARNED #9).
   - serves it at `GET /api/transform/status/:id`: `pending`, `failed` with
     the code, or `done` with the generation. When there is no record and no
     row, the answer is 404.

   `requestId` is optional, so older clients keep working: the API then
   picks the id itself. `GET /api/generations/:id` serves deep links.
4. **Transforms run in a module-level runner**
   (`features/processing/lib/generation-runner.ts`), keyed by request id,
   outside React. The catalog queues a run, and `/generating/:id` fires it
   once the session is ready (LESSONS_LEARNED #20). A remount or a locale
   switch finds the run and does not fire again. The processing screen still
   owns firing and retry (LESSONS_LEARNED #14). Retry queues a new run with a
   new id.
5. **Resume by polling.** After a reload, `/generating/:id` finds no run in
   memory and polls the status endpoint every
   `LIMITS.TRANSFORM_STATUS_POLL_MS`. Runs that were in flight when the page
   reloaded are also kept in sessionStorage, so `GenerationNotifier` picks
   them up on any screen. Polling also covers a lost response: a network
   error, the client timeout, or a 409 from a duplicate send. A 404 means the
   request never arrived or its record has expired, and the screen says so
   and links to History.
6. **No forced navigation.** When a run finishes while its processing
   screen is not open, a toast offers "View" instead.

## Consequences

- Refresh, Back and links work, and a paid result is not lost to a reload
  within an hour.
- A duplicate send costs one Redis write and no credit.
- `done` needs the generation row, because the status answer is built from
  it. When the best-effort insert failed, and wherever no database is
  configured (local dev without Supabase, E2E without a service-role key), a
  resumed run ends as "not found" even though it was charged. E2E fakes the
  `done` answer in the page. Storing the result URL in the Redis record would
  close this gap; it was deferred as duplicating the row.
- Within the TTL a client cannot reuse a request id. After the TTL, a reused
  id collides with its own earlier row (the insert fails, best effort). This
  can only hurt the caller, because keys and rows are scoped per user.
- Each screen is a route, which opens the way for code splitting per screen
  (M2-09, PERF-01).
- `REPLICATE_MOCK_LATENCY_MS` (development and test only) makes "reload
  during a run" reproducible by hand.

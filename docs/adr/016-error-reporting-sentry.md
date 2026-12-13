# ADR-016: Error reporting with Sentry

Date: 2026-11-27
Status: Accepted

## Context

Production errors were visible only in Render and Vercel logs, and only to
someone who went looking. Some server failures were not logged at all: a 5xx
`HttpError` (for example "Prompt not found") went straight into the response
without a log line. Wave E adds error reporting.

The app's requests carry face photos and Supabase JWTs, so the main constraint
is what an error report is allowed to contain.

## Decision

### D1. Sentry for api and web, opt-in by DSN

`@sentry/node` in the api and `@sentry/nextjs` in the web, pinned to the same
exact version. With no DSN (`SENTRY_DSN` for the api, `NEXT_PUBLIC_SENTRY_DSN`
for the web) `Sentry.init` never runs, so dev, tests and E2E never report. A
DSN is not required in production either: a missing DSN turns reporting off
and does not block a deploy.

### D2. api: one capture path, the error-level log

Every `logger.error` and `logger.fatal` line becomes a Sentry event through
the pino integration. To get exactly one event per failure:

- `errorHandler` logs every 5xx, `HttpError` included, with reqId, userId and
  path. It is the only place that logs a request failure.
- A throw site that wraps a lower-level failure passes it as `cause` instead of
  logging it itself: upstream 502, Redis fail-closed 503, history list/delete.
  The event then shows the whole cause chain.
- Sentry's Express auto-capture is turned off (`shouldHandleError: false`). It
  fires before `errorHandler`, it would report `MulterError` and
  `UnsupportedMimeError` as 500s although the client gets a 4xx, and the
  Dedupe integration then drops the pino event, which is the one that carries
  the request context.
- Sentry's `OnUnhandledRejection` is removed, because `process-guards.ts`
  already logs unhandled rejections.

4xx responses are client errors and are not reported.

### D3. web: SDK handlers plus error boundaries

The browser SDK captures uncaught errors and unhandled rejections, and
`onRequestError` captures server render errors. `app/[locale]/error.tsx` is
the first error boundary in the app. It is localized, and its button retries
the segment. `app/global-error.tsx` handles failures in the root layout. Its
strings are inlined per locale so that the message files stay out of the
client bundle.

### D4. Privacy: collect almost nothing

SDK v11 collects request bodies, cookies, headers, user info and stack-frame
local variables by default. Both apps set `dataCollection` to turn each of
those off and allowlist a few request headers. A `beforeSend` scrubber strips
auth and cookie headers, bodies, IP and email as a second layer. Tracing and
Session Replay are not enabled: Replay would record the uploaded photo.

Source maps are uploaded only when `SENTRY_AUTH_TOKEN` is set at build time.
The plugin's build telemetry is off.

## Consequences

- Cost: +43 KB gzip on the first load of `/` (333 → 376 KB), after
  tree-shaking the tracing, replay and debug code.
- Each new error path in the api has to follow D2: throw with `cause` and let
  `errorHandler` log it. Logging at error level and then throwing reports the
  failure twice. `redis-failure.test.ts` checks the single error log for the
  fail-closed path.
- The api tsconfig `lib` is raised from ES2020 to ES2022 for `Error` `cause`.
  `target` is unchanged and the runtime is Node 22.
- Before the first real use: create two Sentry projects (api and web) and set
  `SENTRY_DSN` on Render, plus `NEXT_PUBLIC_SENTRY_DSN`,
  `NEXT_PUBLIC_SENTRY_ENVIRONMENT`, and optionally `SENTRY_AUTH_TOKEN`,
  `SENTRY_ORG` and `SENTRY_PROJECT` on Vercel.

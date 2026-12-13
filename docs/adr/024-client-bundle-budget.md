# ADR-024: Client bundle: shared from source, auth-only Supabase, no zod on first load

- **Status:** Accepted
- **Date:** 2026-12-12
- **Roadmap:** M2-09 (PERF-01)

## Context

The October revision measured 285 KB gzip of first-load JavaScript and
proposed splitting the screens per route with `next/dynamic` (PERF-01).
M2-06 (ADR-023) already gave every screen its own route, and Next.js splits
code per route on its own. Measured on 2026-12-11, each route's own code was
only 1–13 KB gzip. Every page still loaded ~400 KB gzip (not counting the
legacy-browser polyfills), because the weight sat in the root and the shared
`[locale]` layout:

| Chunk content | gzip | Why it was there |
| --- | --- | --- |
| zod, CommonJS build | 61 KB | `@styleme/shared` is CommonJS (the api needs it). One client import of a constant pulled in the whole package, schemas included, and through them all of zod |
| zod locale tables, every language | 42 KB | Same: the CommonJS entry of zod re-exports them |
| zod, ES module build | 31 KB | `lib/env.ts` validated env with zod; Sentry's client instrumentation imports it, so it sat in the root chunk |
| `@supabase/supabase-js` | 53 KB | The web uses only anonymous auth, but the client bundled realtime, postgrest, storage and functions |

So zod shipped twice on every page, and the per-screen split the audit
asked for would have saved almost nothing.

## Decision

1. **Shared is bundled from source in the web.** `next.config.ts` aliases
   `@styleme/shared` to `packages/shared/src/index.ts` (Turbopack
   `resolveAlias`), and shared's `package.json` declares
   `"sideEffects": false`. Only what a module imports ships. The api keeps
   the CommonJS `dist` (LESSONS #11). Types still resolve from `dist`, so
   `npm run build:shared` is still needed for typecheck.
2. **Auth-only Supabase client.** The web depends on `@supabase/auth-js`
   instead of `@supabase/supabase-js` and builds the client with the options
   `createClient` passed: auth URL, headers, flow type and, above all, the
   storage key `sb-<project-ref>-auth-token`. A different key would sign
   every returning visitor in as a new anonymous user and cut them off from
   their history and credits. A script compared both clients for three URL
   shapes. A browser check against a faked Supabase origin confirmed: one
   sign-up, the session stored under the old key, the Bearer token on API
   calls, and no new sign-up after a reload.
3. **No zod on first load.**
   - `lib/env.ts` validates its eight variables by hand, with the same rules:
     '' is unset, defaults apply, a bad URL or ad provider throws at startup.
     `zod/mini` was tried first. It still cost ~23 KB, because zod 4.6
     defines its schemas at module top level without pure annotations, so a
     bundler keeps them all.
   - The `?ref=` check in analytics uses `EVENT_REF_PATTERN`, a regex exported
     from shared that `clientEventSchema` also uses.
   - Page id validation moved from `lib/routes.ts` (imported by the client
     header) to `lib/route-params.ts` (Server Components only).
   - The catalog's Describe and Reference modes load on demand
     (`next/dynamic`) and are prefetched when the browser is idle. The
     Describe form is the only client code that still needs zod and React
     Hook Form.

## Result

First-load JS per route, gzip, from the build manifests (Turbopack prints
none). Legacy polyfills are excluded, since modern browsers skip them:

| Route | Before | After |
| --- | --- | --- |
| `/` upload | 402 KB | 241 KB |
| `/style` | 413 KB | 241 KB |
| `/generating/:id`, `/result/:id` | 400–402 KB | 239–241 KB |
| `/history`, `/history/:id` | 403 KB | 242 KB |
| root (React, Next.js, Sentry) | 197 KB | 168 KB |

## Consequences

- About 160 KB gzip less JavaScript to download, parse and run on every page.
- A web-only change under `packages/shared/src` reaches the dev server
  without a rebuild. The api still needs `build:shared` and a restart.
- An import in client code can bring zod back silently: importing any
  schema does it. Watch the route sizes when touching client imports of
  `@styleme/shared`. Server Components can import schemas freely.
- `lib/env.ts` no longer follows the "validate with Zod" convention. It is
  the only exception, and the reason is written at its top.
- The CSP still allows the Supabase realtime websocket origin, which the web
  no longer opens. It does no harm, and keeping it saves an edit of the
  security headers. Remove it with the next change there.
- Not done: `@supabase/auth-js` (25 KB) still loads eagerly, because
  anonymous sign-in starts on mount and gates every API call. Sentry (part
  of the root chunk) stays eager so it catches errors from the first moment.

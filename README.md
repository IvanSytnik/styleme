# StyleMe

AI hairstyle try-on: upload a selfie, pick a style, get a photorealistic result. Every credit is spent on the server, never on the client's word.

[![CI](https://github.com/IvanSytnik/styleme/actions/workflows/ci.yml/badge.svg)](https://github.com/IvanSytnik/styleme/actions/workflows/ci.yml)

**Live:** <https://styleme.sytnik-studio.com>. **Status:** a closed beta is in preparation. The app is deployed, but some beta blockers are still open (see [Known limitations](#known-limitations-honest)).

A user uploads a photo and chooses a hairstyle in one of three ways:

- from a catalog of 40 presets;
- as a free-text description;
- with a reference photo.

The image is generated on Replicate by the model that `IMAGE_MODEL` selects (default `google/nano-banana`, [ADR-022](docs/adr/022-image-model-seam-and-bakeoff.md)). Every generation costs real money, so quota, spend caps and abuse resistance all live on the server. The client is trusted with none of them.

---

## The problem with v2

This repository is a rewrite of an earlier MVP ([ADR-001](docs/adr/001-hybrid-rewrite.md)):

- **Monetization lived in `localStorage`.** Ad credits could be minted by opening DevTools.
- **There was no server-side quota.** The backend had no auth, no rate limiting and no quotas.
- **The frontend was a single 633-line `App.tsx`** on an unmaintained CRA toolchain.
- **Images were uploaded as base64 inside JSON** behind `express.json({ limit: '50mb' })`: a 33 % size overhead and a parser DoS surface ([ADR-005](docs/adr/005-phase-0-security.md)).

v3 keeps the working backend logic, rebuilds the frontend in Next.js, and moves everything billing-adjacent behind Supabase-authenticated, Redis-backed server checks.

---

## How it works

```mermaid
flowchart LR
    Browser["Browser"]

    subgraph Vercel["Vercel"]
        Web["Next.js 16 app<br/>styleme.sytnik-studio.com"]
    end

    subgraph Render["Render"]
        API["Express API<br/>styleme-api.sytnik-studio.com"]
    end

    Supabase[("Supabase<br/>anonymous auth, Postgres RLS,<br/>private Storage")]
    Redis[("Upstash Redis<br/>credits, caps, rate limits,<br/>ad nonces, request ids")]
    Replicate["Replicate<br/>image model"]

    Browser -->|"loads app (HTML/JS)"| Web
    Browser -->|"anonymous sign-in"| Supabase
    Browser -->|"multipart + Bearer JWT"| API
    API -->|"JWKS verify, service-role writes,<br/>signed result URLs"| Supabase
    API -->|"atomic INCR / SET NX"| Redis
    API -->|"image + server-side prompt"| Replicate
```

The browser loads the app from Vercel and then calls the API directly; Next.js does not proxy API traffic. The web app never holds a service-role key and never talks to Replicate.

**One generation, step by step:**

1. The browser downscales the photo on a Canvas to a 1024 px maximum edge. The downscale is EXIF-aware, and HEIC is accepted where the browser can decode it.
2. The browser picks a request id (UUID) and opens `/generating/<id>`. It POSTs `multipart/form-data` with the Supabase-issued JWT.
3. The API verifies the JWT and applies the per-IP and per-user rate limits. It then claims the request id (`SET NX`), so a repeated request is refused and never charged twice.
4. The API atomically reserves a credit, a slot of the client network's daily cap and a slot of the service's daily cap. If any reservation fails, the earlier ones are released.
5. `sharp` validates the bytes and re-encodes the image. The preset prompt is resolved on the server. Replicate is called under a deadline, with retry on throttling.
6. The result is copied into a private Storage bucket, and a row is written to `generations` under the request id. The response carries a short-lived signed URL and a fresh balance. The credit is refunded whenever the user gets no result.
7. If the page is reloaded or the response is lost, the browser polls `GET /api/transform/status/:id` and shows the result anyway ([ADR-023](docs/adr/023-url-routing-and-generation-resume.md)).

---

## Server-side controls

All numeric limits come from [`packages/shared/src/constants/limits.ts`](packages/shared/src/constants/limits.ts), which the API and the web app share.

| Guarantee | How | Where |
| --- | --- | --- |
| **Authentication** | Supabase JWT verified with `jose`: ES256/RS256 via JWKS, with an HS256 fallback for legacy projects. The dev-user fallback is refused in production | [`middleware/auth.ts`](apps/api/src/middleware/auth.ts) |
| **Credits** | `QUOTA.FREE_DAILY` = **3** free generations per UTC day per user, reserved atomically *before* the paid call and refunded on failure. Rewarded credits are capped at **50** and expire **7** days after the last grant ([ADR-020](docs/adr/020-spend-caps.md)) | [`lib/quota.ts`](apps/api/src/lib/quota.ts) |
| **Spend caps** | Per client network: **30** generations per UTC day (IPv6 counted per /64). Service-wide: **300** per day, the budget breaker; `0` acts as a kill switch. Both can be overridden by env ([ADR-020](docs/adr/020-spend-caps.md), [ADR-021](docs/adr/021-global-budget-breaker.md)) | [`lib/daily-caps.ts`](apps/api/src/lib/daily-caps.ts) |
| **Rate limits** | **60** requests per minute per IP across `/api/*`; **10** transforms per hour per user | [`lib/rate-limit.ts`](apps/api/src/lib/rate-limit.ts) |
| **Request idempotency** | A client-chosen `requestId` is claimed with `SET NX` before anything is reserved. A repeat gets 409 `DUPLICATE_REQUEST`, and the outcome stays readable for 1 h ([ADR-023](docs/adr/023-url-routing-and-generation-resume.md)) | [`lib/transform-requests.ts`](apps/api/src/lib/transform-requests.ts) |
| **Upstream deadline** | The model call, retries included, runs under a 90 s budget. When the budget runs out, the API answers 504 and the prediction is cancelled | [`routes/transform.ts`](apps/api/src/routes/transform.ts) |
| **Rewarded-ad nonce contour** | A server-issued nonce is bound to the user. The minimum watch is **15** s, there are at most **10** views per day, and the nonce is burned atomically ([ADR-009](docs/adr/009-rewarded-ads.md)). The endpoints are off in production unless `ADS_ENABLED` is set | [`lib/ad-session.ts`](apps/api/src/lib/ad-session.ts), [`routes/billing.ts`](apps/api/src/routes/billing.ts) |
| **Upload validation** | Multipart uploads, at most **2 MB** after the client-side resize (originals over **25 MB** are rejected first). Images are validated by their bytes, not the declared type, with pixel-bounded decoding and a JPEG re-encode. JSON bodies are capped at **256 KB** | [`lib/image-input.ts`](apps/api/src/lib/image-input.ts), [`validate-source-file.ts`](apps/web/src/lib/validate-source-file.ts) |
| **Redis failure policy** | Reads fail open. Anything that spends money fails closed with 503 `SERVICE_UNAVAILABLE` ([ADR-015](docs/adr/015-redis-failure-policy.md)) | [`middleware/error-handler.ts`](apps/api/src/middleware/error-handler.ts) |
| **Sanitized errors** | Every response uses the `{ success, data?, error?: { code, message } }` envelope with a stable `code` from `ERROR_CODES`. Raw exception messages never reach clients in production | [`middleware/error-handler.ts`](apps/api/src/middleware/error-handler.ts) |
| **Result storage and retention** | Results live in a private Storage bucket and are served as 1 h signed URLs. They are erased after **30** days, or at once on "Delete" / "Delete all my data". A content-free billing stub remains ([ADR-017](docs/adr/017-result-storage-and-retention.md)) | [`lib/result-storage.ts`](apps/api/src/lib/result-storage.ts), [`lib/retention.ts`](apps/api/src/lib/retention.ts) |
| **Row-level security** | Users can only read their own `generations` rows. All writes go through the API with the service role | [`supabase/migrations/`](supabase/migrations/) |
| **Server-only prompts** | Preset prompts are exported only via the `@styleme/shared/hairstyles/prompts` subpath and imported only by the API | [`packages/shared/package.json`](packages/shared/package.json) |
| **Fail-fast env** | Env is validated by Zod at import. Production refuses to start without `FRONTEND_URL`, Supabase and Upstash, or with `REPLICATE_MOCK`. Non-production processes refuse production hosts ([ADR-013](docs/adr/013-environment-separation.md)) | [`env-config.ts`](apps/api/src/env-config.ts) |
| **Web security headers** | CSP, Permissions-Policy, `X-Frame-Options`, `nosniff` and Referrer-Policy on every response | [`security-headers.ts`](apps/web/src/lib/security-headers.ts) |
| **Log redaction and error reporting** | pino redacts auth headers, cookies and every token field. Sentry is optional on both apps, with scrubbed events ([ADR-016](docs/adr/016-error-reporting-sentry.md)) | [`logger.ts`](apps/api/src/logger.ts), [`instrument.ts`](apps/api/src/instrument.ts) |
| **Product events** | First-party funnel events. The API records generation events itself, and the client can send only `visit`, `upload`, `download` and `share` ([ADR-019](docs/adr/019-product-events.md)) | [`db/events.ts`](apps/api/src/db/events.ts) |

---

## Web app

- **Screens are URLs** ([ADR-023](docs/adr/023-url-routing-and-generation-resume.md)):

  | Path | Screen |
  | --- | --- |
  | `/` | Upload |
  | `/style` | Catalog. Needs a photo in memory; without one it redirects to `/` |
  | `/generating/:id` | Processing. Resumes after a reload |
  | `/result/:id` | Result |
  | `/history` | History list |
  | `/history/:id` | One past result |

  English is unprefixed; `/de`, `/uk` and `/ru` are prefixed ([ADR-010](docs/adr/010-i18n-catalog-data-model.md)).
- **Reload, Back and locale switches never lose or repeat a generation.** Transforms run in a module-level runner keyed by request id. A run that finishes while its screen is closed is announced with a toast; the app no longer jumps to the result on its own.
- **The photo is never persisted, on the server or in the browser.** A result opened after a reload shows only the "after" image.
- **Other features:** in-app camera with a native fallback ([ADR-018](docs/adr/018-in-app-camera-and-heic.md)), light and dark themes, keyboard support for radio groups and tabs, reduced motion, pinch zoom, and localized metadata and 404/error pages.

---

## Measured

| What | Result |
| --- | --- |
| Unit tests, `packages/shared` (Vitest) | **17 passed** (2026-12-11) |
| Unit, HTTP and contract tests, `apps/api` (Vitest) | **257 passed** in 19 files (2026-12-11). The Upstash half of the dual-backend contract test runs only when `TEST_UPSTASH_*` is set |
| E2E (Playwright, Chromium) | **19 tests in 8 spec files**: happy path, quota, locale routing, URL routing and resume, camera, events, keyboard a11y, security headers. CI runs them as a non-blocking job |
| First-load JS per route (gzip, from build manifests) | **239–242 KB**, down from ~400–413 KB (2026-12-12, [ADR-024](docs/adr/024-client-bundle-budget.md)) |
| Lighthouse 12.8.2, mobile (2026-10-23, before M1) | Performance **83** · Accessibility **93** · Best practices **96** · SEO **100** |
| ADRs | 24 (001–024) |
| i18n | 4 locales (en, de, uk, ru), **264 keys each**, no key drift |
| Hairstyle presets | **40** (20 women's, 20 men's) |

---

## Known limitations (honest)

- **No legal pages yet.** There is no imprint, privacy policy or terms, and no notice that photos are processed by Replicate in the US. This is a beta blocker waiting on an owner decision (D-8).
- **No CAPTCHA on anonymous sign-in.** Cloudflare Turnstile is planned. Until it lands, the per-network and service-wide daily caps bound the spend.
- **No content moderation** of uploaded photos.
- **No real ad provider.** The rewarded-ad endpoints are off in production, and the `gpt` provider is a skeleton.
- **The image model is not final.** The bake-off between candidate models has not been run yet ([ADR-022](docs/adr/022-image-model-seam-and-bakeoff.md)).
- **A resumed generation needs its database row.** If the best-effort insert failed, a result picked up after a reload shows "not found" even though it was charged ([ADR-023](docs/adr/023-url-routing-and-generation-resume.md)).
- **Hosting:**
  - **Cold starts.** On Render's free tier the API spins down when idle; one cold start was measured at 32 s.
  - **Distance.** The API runs in US-West, while Supabase and the target users are in the EU ([ADR-014](docs/adr/014-hosting-and-domains.md)).
- **E2E in CI** is non-blocking. Its Supabase anon-key secret needs refreshing.

---

## Stack

| Layer | Technology |
| --- | --- |
| Monorepo | npm workspaces: `apps/api`, `apps/web`, `packages/shared` ([ADR-002](docs/adr/002-monorepo.md)) |
| Web | Next.js 16.5 (App Router, Turbopack), React 19.2, TanStack Query 5, Zustand 5, React Hook Form, next-intl 4, next-themes, CSS Modules + design tokens |
| API | Express 4, TypeScript 5 (strict), multer 2, sharp 0.35, jose, pino, helmet |
| Data | Supabase (anonymous auth, Postgres + RLS, Storage), Upstash Redis (REST) |
| AI | Replicate; the model is chosen by `IMAGE_MODEL` |
| Validation | Zod 4, schemas shared between client and server |
| Monitoring | Sentry (optional), first-party product events |
| Tests | Vitest, Playwright |
| CI | GitHub Actions |
| Hosting | Vercel (web), Render (API), Cloudflare DNS ([ADR-014](docs/adr/014-hosting-and-domains.md)) |

---

## Repository structure

```text
apps/
  api/                   Express + TypeScript (CommonJS)
    src/
      env-config.ts      Zod env schema and production guards
      server.ts, app.ts  process entry; middleware chain and routers
      middleware/        auth, rate-limit, validate, error-handler, request-id
      routes/            health, hairstyles, transform, billing, generations, events
      lib/               redis, quota, daily-caps, transform-requests, ad-session,
                         image-input, image-models, result-storage, retention, replicate-*
      db/                generations and events tables (service role)
      scripts/           model bake-off runner
    tests/               Vitest unit, HTTP and dual-backend contract tests
  web/                   Next.js 16 App Router
    src/
      app/[locale]/(app)/  one route per screen (see Web app)
      features/          upload, catalog, processing, result, history, rewards, theme
      lib/               api-client, auth-provider, app-store, routes, env, image-resize
      i18n/              next-intl routing, navigation, request config
      messages/          en, de, uk, ru
      proxy.ts           next-intl locale negotiation
    e2e/                 Playwright specs
packages/shared/         types, Zod schemas, limits, error codes, catalog, server-only prompts
supabase/migrations/     idempotent SQL migrations
docs/adr/                architecture decision records
.github/workflows/       CI
```

---

## Run locally

**Use your own Supabase and Upstash projects for development, never the production ones.** Non-production processes refuse production hosts. You can also leave Supabase and Upstash empty: in development the API falls back to a deterministic dev user and an in-memory Redis, and the web app treats empty `NEXT_PUBLIC_SUPABASE_*` values as unset. Without Supabase, history is empty and a generation resumed after a reload cannot be shown.

Prerequisites: Node.js 22 (`.nvmrc`) and npm 9+. A Replicate token is only needed with `REPLICATE_MOCK=0`; outside production the mock is on by default.

```bash
git clone https://github.com/IvanSytnik/styleme.git
cd styleme
npm install

cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local

npm run build:shared   # required first: the API runs @styleme/shared from dist/, both apps typecheck against it
npm run dev:api        # http://localhost:3001
npm run dev:web        # http://localhost:3000
```

If you use your own Supabase project:

1. Enable anonymous sign-ins.
2. Apply the migrations in [`supabase/migrations/`](supabase/migrations/) in filename order. They are idempotent.

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | `tsc --noEmit` across workspaces |
| `npm run test` | Vitest (shared + api) |
| `npm run e2e --workspace=@styleme/web` | Playwright. Boots both servers with `REPLICATE_MOCK=1` and uses real Supabase anonymous auth from your env (see `apps/web/.env.e2e.example`). Run `rm -rf apps/web/.next` first after code changes |
| `npm run lint --workspace=@styleme/web` | ESLint 9 |
| `npm run build:api` / `npm run build:web` | Production builds |

Any change under `packages/shared/src` requires `npm run build:shared` and an API restart.

### Environment variables

**API** (`apps/api/.env`, see [`.env.example`](apps/api/.env.example)). "Prod" means the process exits at boot when the variable is missing and `NODE_ENV=production`.

| Variable | Required | Notes |
| --- | --- | --- |
| `REPLICATE_API_TOKEN` | Yes | Any non-empty value works while the mock is on |
| `FRONTEND_URL` | Prod | The single allowed CORS origin. Defaults to `http://localhost:3000` |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Prod | The service-role key stays in the API only |
| `SUPABASE_JWT_SECRET` | No | Legacy HS256 projects only |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Prod | Set both or neither |
| `IMAGE_MODEL` | No | A production model spec; defaults to `nano-banana` |
| `REPLICATE_MOCK` | No | Unset means on outside production. `0` calls the real model. Refused in production |
| `REPLICATE_MOCK_LATENCY_MS` | No | Mock duration, default 300. Raise it to test resume mid-run |
| `TRANSFORM_PER_IP_PER_DAY`, `TRANSFORM_GLOBAL_PER_DAY` | No | Override the daily caps (30 and 300). A global value of `0` stops all generation |
| `TRUST_PROXY_HOPS` | No | Proxies trusted for `X-Forwarded-For`; default 1. Verify after every hosting change |
| `ADS_ENABLED` | No | Rewarded-ad endpoints. Unset means on outside production and off in production |
| `SENTRY_DSN`, `SENTRY_ENVIRONMENT` | No | Unset means reporting is off |
| `PORT`, `NODE_ENV`, `LOG_LEVEL` | No | Defaults: `3001`, `development`, `info` |

**Web** (`apps/web/.env.local`). All are optional, and an empty value means unset.

| Variable | Default | Notes |
| --- | --- | --- |
| `NEXT_PUBLIC_API_URL` | `http://localhost:3001` | |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | unset | Unset means the dev-user fallback |
| `NEXT_PUBLIC_SITE_URL` | `https://styleme.sytnik-studio.com` | Canonical, hreflang and Open Graph URLs |
| `NEXT_PUBLIC_AD_PROVIDER` | `dev` | `dev` (15 s test modal), `gpt` (skeleton), `off`. Production uses `off` |
| `NEXT_PUBLIC_SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_ENVIRONMENT` | unset | Use the web project's DSN |
| `NEXT_PUBLIC_FEEDBACK_URL` | unset | Where "Feedback" links point. Unset hides them |

---

## Deploy

| Part | Platform | Domain |
| --- | --- | --- |
| Web | Vercel, project root `apps/web` ([`vercel.json`](apps/web/vercel.json) builds `@styleme/shared` first) | `styleme.sytnik-studio.com` |
| API | Render web service (liveness at `/health`) | `styleme-api.sytnik-studio.com` |
| DNS | Cloudflare, **DNS-only** (unproxied) CNAMEs to Vercel and Render | `sytnik-studio.com` |

Production checklist:

- **API:** `FRONTEND_URL=https://styleme.sytnik-studio.com`.
- **Vercel:** `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SUPABASE_*` and `NEXT_PUBLIC_AD_PROVIDER=off`.
- **Order:** apply new migrations to the database before deploying the API that needs them.
- **Rebuilds:** `NEXT_PUBLIC_*` values are inlined at build time, so changing them requires a redeploy.
- **Credentials** come from the provider dashboards, never from the repository.

The rationale is in [ADR-014](docs/adr/014-hosting-and-domains.md).

### API endpoints

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health` | — | Liveness: status and API version |
| `GET` | `/api/hairstyles` | — | Preset catalog metadata (no prompts) |
| `POST` | `/api/transform` | Bearer | Transform by preset ID |
| `POST` | `/api/transform/custom` | Bearer | Transform by free-text description |
| `POST` | `/api/transform/reference` | Bearer | Transform from a reference photo |
| `GET` | `/api/transform/status/:id` | Bearer | Outcome of a transform by request id: `pending`, `failed`, `done` |
| `GET` | `/api/billing/balance` | Bearer | Free and rewarded credits |
| `POST` | `/api/billing/ad-session` | Bearer | Issue a user-bound ad nonce (when ads are enabled) |
| `POST` | `/api/billing/grant-reward` | Bearer | Redeem a nonce for a credit (when ads are enabled) |
| `GET` | `/api/generations` | Bearer | History, keyset-paginated |
| `GET` | `/api/generations/:id` | Bearer | One result |
| `DELETE` | `/api/generations/:id` | Bearer | Erase one result |
| `DELETE` | `/api/generations` | Bearer | "Delete all my data": results, prompts, events |
| `POST` | `/api/events` | Bearer | First-party product event |

All three transform endpoints accept an optional `requestId` (UUID) field.

---

## Architecture decisions

| ADR | Title | Note |
| --- | --- | --- |
| [001](docs/adr/001-hybrid-rewrite.md) | Hybrid rewrite strategy | |
| [002](docs/adr/002-monorepo.md) | Monorepo with npm workspaces | Hosting parts superseded by ADR-014 |
| [003](docs/adr/003-nextjs-app-router.md) | Web framework: Next.js 16 App Router | |
| [004](docs/adr/004-auth-data-stack.md) | Auth + data stack: Supabase + Upstash Redis | Hosting parts superseded by ADR-014 |
| [005](docs/adr/005-phase-0-security.md) | Phase 0 security architecture | Hosting parts superseded by ADR-014 |
| [006](docs/adr/006-design-system.md) | Design system & theming | |
| [007](docs/adr/007-day4-stack.md) | Custom prompt, reference photo, toast notifications | |
| [008](docs/adr/008-history-and-soft-delete.md) | Generation history + soft delete | |
| [009](docs/adr/009-rewarded-ads.md) | Rewarded ads: nonce contour instead of SSV | |
| [010](docs/adr/010-i18n-catalog-data-model.md) | i18n strategy & catalog data model | |
| [011](docs/adr/011-testing-strategy.md) | Testing strategy: Vitest, DI factories, dual-backend contract tests, CI | |
| [012](docs/adr/012-e2e-replicate-mock.md) | E2E testing: Playwright, Replicate mock, restored i18n middleware | |
| [013](docs/adr/013-environment-separation.md) | Environment separation | |
| [014](docs/adr/014-hosting-and-domains.md) | Hosting and domains | Supersedes the hosting parts of 002, 004 and 005 |
| [015](docs/adr/015-redis-failure-policy.md) | Redis failure policy | |
| [016](docs/adr/016-error-reporting-sentry.md) | Error reporting with Sentry | |
| [017](docs/adr/017-result-storage-and-retention.md) | Result storage and retention | |
| [018](docs/adr/018-in-app-camera-and-heic.md) | In-app camera and HEIC | |
| [019](docs/adr/019-product-events.md) | First-party product events | |
| [020](docs/adr/020-spend-caps.md) | Spend caps | |
| [021](docs/adr/021-global-budget-breaker.md) | Global daily budget breaker | |
| [022](docs/adr/022-image-model-seam-and-bakeoff.md) | Image model seam and bake-off | |
| [023](docs/adr/023-url-routing-and-generation-resume.md) | URL routing and generation resume | |
| [024](docs/adr/024-client-bundle-budget.md) | Client bundle: shared from source, auth-only Supabase, no zod on first load | |

---

## License and contact

Proprietary. See [`LICENSE`](LICENSE). The source is published for evaluation and review only; it is not licensed for use, modification or redistribution.

Author: Ivan Sytnik, [github.com/IvanSytnik](https://github.com/IvanSytnik). For licensing inquiries, contact the copyright holder.

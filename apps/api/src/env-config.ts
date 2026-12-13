/**
 * Environment parsing and policy, without side effects.
 *
 * env.ts loads .env and calls parseEnv(process.env) once at import. Tests call
 * parseEnv with plain objects, so they never read a developer's .env file.
 *
 * parseEnv throws on any invalid configuration, which stops the process at
 * import:
 *  - schema errors
 *  - production without full Supabase + Upstash config
 *  - production with the Replicate mock enabled (ADR-012): it would serve fake
 *    generations and write garbage billing rows
 *  - outside production, any URL that points at a production service (ADR-013)
 */

import { z } from 'zod';

import { assertNoProductionHosts } from '@styleme/shared/env-guard';

import {
  DEFAULT_IMAGE_MODEL_ID,
  PRODUCTION_IMAGE_MODEL_IDS,
  findImageModel,
  type ImageModelSpec,
} from './lib/image-models';

/**
 * Treats an empty string as "not set".
 *
 * Orchestrators substitute '' for an absent value rather than omitting the
 * key — GitHub Actions does it for a missing secret, and playwright.config's
 * webServer env does it via `process.env.X ?? ''`. Zod's `.optional()` admits
 * only `undefined`, so an absent secret reached `.url()` as an empty string
 * and hard-failed env parsing: the api exited at import, never bound its
 * port, and E2E surfaced it as an opaque "Timed out waiting 60000ms from
 * config.webServer" instead of "this env var is not configured".
 *
 * Absent must read as absent so the documented dev/test fallbacks (deterministic
 * dev user, in-memory Redis) engage. Production strictness is unaffected: the
 * production checks below still refuse to start on a missing value.
 */
const optionalEnv = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === '' ? undefined : v), schema.optional());

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3001),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),

  FRONTEND_URL: z.string().url().default('http://localhost:3000'),

  REPLICATE_API_TOKEN: z.string().min(1, 'REPLICATE_API_TOKEN is required'),

  /**
   * Replicate mock: transform endpoints return a canned image instead of
   * calling the model. Unset means ON outside production, so a local run never
   * bills by accident; set '0' or 'false' to call the real model. Forbidden in
   * production.
   */
  REPLICATE_MOCK: optionalEnv(z.enum(['0', '1', 'false', 'true'])),
  /**
   * M2-06: how long the mock "runs" (default 300 ms). Raise it to reload or
   * navigate mid-generation in a manual or E2E check of resume.
   */
  REPLICATE_MOCK_LATENCY_MS: optionalEnv(z.coerce.number().int().min(0).max(120_000)),

  /**
   * M1-02 (ADR-022): which image model the transforms run. Only specs marked
   * `production` in lib/image-models.ts are accepted.
   */
  IMAGE_MODEL: z.enum(PRODUCTION_IMAGE_MODEL_IDS).default(DEFAULT_IMAGE_MODEL_ID),

  // Supabase — server-side
  SUPABASE_URL: optionalEnv(z.string().url()),
  SUPABASE_ANON_KEY: optionalEnv(z.string()),
  SUPABASE_SERVICE_ROLE_KEY: optionalEnv(z.string()),
  /**
   * Legacy HS256 JWT Secret. Required only for older Supabase projects
   * that still sign with HS256. Newer projects use asymmetric keys
   * (ES256/RS256) verified via the JWKS endpoint — for those this is unused.
   */
  SUPABASE_JWT_SECRET: optionalEnv(z.string()),

  // Upstash Redis
  UPSTASH_REDIS_REST_URL: optionalEnv(z.string().url()),
  UPSTASH_REDIS_REST_TOKEN: optionalEnv(z.string()),

  /**
   * Sentry error reporting. Optional everywhere, including production: an
   * absent DSN disables reporting (see instrument.ts) rather than blocking a
   * deploy. SENTRY_ENVIRONMENT defaults to NODE_ENV.
   */
  SENTRY_DSN: optionalEnv(z.string().url()),
  SENTRY_ENVIRONMENT: optionalEnv(z.string()),

  /**
   * M1-05 (ADR-020). Proxies in front of the api whose X-Forwarded-For
   * entries Express may trust when it derives req.ip. Too low and every
   * user shares the proxy's address (one per-IP bucket for everybody); too
   * high and a client can forge its own address. Verify against the logs
   * ("[caps] ip slot") after every hosting change (SEC-08).
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),

  /** Overrides RATE_LIMITS.TRANSFORM_PER_IP_PER_DAY, e.g. 1 to prove the cap on prod. */
  TRANSFORM_PER_IP_PER_DAY: optionalEnv(z.coerce.number().int().positive()),

  /**
   * M2-00 (ADR-021): generations per UTC day for the whole service, the
   * daily budget breaker. Overrides RATE_LIMITS.TRANSFORM_GLOBAL_PER_DAY;
   * 0 turns generation off (kill switch).
   */
  TRANSFORM_GLOBAL_PER_DAY: optionalEnv(z.coerce.number().int().min(0)),

  /**
   * Rewarded-ad endpoints (ad-session, grant-reward). Unset means on outside
   * production and OFF in production: while the web app shows no ads, a
   * script must not farm credits through them (SEC-02).
   */
  ADS_ENABLED: optionalEnv(z.enum(['0', '1', 'false', 'true'])),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export type Env = z.infer<typeof envSchema>;

export interface LoadedEnv {
  env: Env;
  isProd: boolean;
  hasSupabase: boolean;
  hasUpstash: boolean;
  isReplicateMock: boolean;
  /** Whether the rewarded-ad endpoints answer (ADS_ENABLED). */
  adsEnabled: boolean;
  /** The spec IMAGE_MODEL selects. */
  imageModel: ImageModelSpec;
  /** Prepended to every Redis key: none in production, `dev:` elsewhere. */
  redisKeyPrefix: string;
}

export interface ParseEnvOptions {
  /** Overrides the production host list; tests use synthetic hosts. */
  productionHostFingerprints?: readonly string[];
}

export function parseEnv(raw: NodeJS.ProcessEnv, options: ParseEnvOptions = {}): LoadedEnv {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `[env] Invalid environment configuration: ${JSON.stringify(z.flattenError(parsed.error).fieldErrors)}`,
    );
  }
  const env = parsed.data;
  const isProd = env.NODE_ENV === 'production';
  const mockRequested = env.REPLICATE_MOCK === '1' || env.REPLICATE_MOCK === 'true';

  if (isProd) {
    // Production: full Supabase + Upstash required. JWT secret is OPTIONAL —
    // modern projects use JWKS-based verification with no shared secret.
    //
    // FRONTEND_URL carries a localhost default for dev convenience, so the parsed
    // value is never absent — check the RAW one. Without this, a prod deploy that
    // forgot the var starts happily and then rejects every browser request: CORS
    // is deliberately single-origin (app.ts), so the default pins the only
    // allowed origin to http://localhost:3000. Empty string reads as absent, per
    // the optionalEnv rationale above.
    const rawFrontendUrl = raw.FRONTEND_URL;
    const requiredInProd = [
      ['FRONTEND_URL', rawFrontendUrl === '' ? undefined : rawFrontendUrl],
      ['SUPABASE_URL', env.SUPABASE_URL],
      ['SUPABASE_ANON_KEY', env.SUPABASE_ANON_KEY],
      ['SUPABASE_SERVICE_ROLE_KEY', env.SUPABASE_SERVICE_ROLE_KEY],
      ['UPSTASH_REDIS_REST_URL', env.UPSTASH_REDIS_REST_URL],
      ['UPSTASH_REDIS_REST_TOKEN', env.UPSTASH_REDIS_REST_TOKEN],
    ] as const;
    const missing = requiredInProd.filter(([, v]) => !v).map(([k]) => k);
    if (missing.length > 0) {
      throw new Error(`[env] Production requires: ${missing.join(', ')}`);
    }
    if (mockRequested) {
      throw new Error(
        '[env] REPLICATE_MOCK is forbidden in production — it would serve fake generations and corrupt billing data.',
      );
    }
  } else {
    assertNoProductionHosts(
      { SUPABASE_URL: env.SUPABASE_URL, UPSTASH_REDIS_REST_URL: env.UPSTASH_REDIS_REST_URL },
      options.productionHostFingerprints,
    );
  }

  // A half-configured service is a misconfiguration, not "absent". Without this
  // check, SUPABASE_URL without SUPABASE_ANON_KEY made the api crash at import
  // inside createClient ("supabaseKey is required"), which E2E surfaced only as
  // a webServer start-up timeout. Upstash would silently fall back to in-memory
  // Redis instead, hiding that the configured database is not being used.
  const pairs = [
    ['SUPABASE_URL', env.SUPABASE_URL, 'SUPABASE_ANON_KEY', env.SUPABASE_ANON_KEY],
    ['UPSTASH_REDIS_REST_URL', env.UPSTASH_REDIS_REST_URL, 'UPSTASH_REDIS_REST_TOKEN', env.UPSTASH_REDIS_REST_TOKEN],
  ] as const;
  for (const [aName, a, bName, b] of pairs) {
    if (Boolean(a) !== Boolean(b)) {
      const [setName, missingName] = a ? [aName, bName] : [bName, aName];
      throw new Error(`[env] ${setName} is set but ${missingName} is missing — set both or neither.`);
    }
  }

  return {
    env,
    isProd,
    hasSupabase: Boolean(env.SUPABASE_URL),
    hasUpstash: Boolean(env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN),
    isReplicateMock: !isProd && (env.REPLICATE_MOCK === undefined || mockRequested),
    imageModel: findImageModel(env.IMAGE_MODEL)!,
    adsEnabled:
      env.ADS_ENABLED === undefined ? !isProd : env.ADS_ENABLED === '1' || env.ADS_ENABLED === 'true',
    redisKeyPrefix: isProd ? '' : 'dev:',
  };
}

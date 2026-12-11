/**
 * Runtime-validated environment for the web app.
 */

import { z } from 'zod';

/**
 * Every variable reads '' as absent: Vercel, CI and the E2E config substitute
 * '' for an unset variable, and `.url()` rejects ''. Without this, an empty
 * NEXT_PUBLIC_SUPABASE_URL threw at import and took the whole app down
 * instead of selecting the dev-user fallback.
 */
const unset = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), schema);

const publicEnvSchema = z.object({
  NEXT_PUBLIC_API_URL: unset(z.string().url().default('http://localhost:3001')),
  /** Public origin of the web app: canonical, hreflang and Open Graph URLs (M1-14). */
  NEXT_PUBLIC_SITE_URL: unset(z.string().url().default('https://styleme.sytnik-studio.com')),
  NEXT_PUBLIC_SUPABASE_URL: unset(z.string().url().optional()),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: unset(z.string().optional()),
  /**
   * Day 6 (ADR-009): which rewarded-ad provider to use.
   *  - 'dev' — built-in 15s modal, no real ad. Default for development.
   *  - 'gpt' — Google Publisher Tag rewarded ads (requires Ad Manager
   *            approval; adapter is a skeleton until then).
   *  - 'off' — button renders as "Coming soon" (set this in production
   *            until GPT is live, so users can't farm credits via the
   *            dev modal).
   */
  NEXT_PUBLIC_AD_PROVIDER: unset(z.enum(['dev', 'gpt', 'off']).default('dev')),
  /**
   * Wave E: Sentry error reporting. Optional; absent means reporting is off
   * (dev, E2E). Use the web project's DSN, not the api one.
   */
  NEXT_PUBLIC_SENTRY_DSN: unset(z.string().url().optional()),
  /** Defaults to NODE_ENV. Set per Vercel environment (production / preview). */
  NEXT_PUBLIC_SENTRY_ENVIRONMENT: unset(z.string().optional()),
  /** M1-11: where "Feedback" links go (a form, not a personal address). Unset = no links. */
  NEXT_PUBLIC_FEEDBACK_URL: unset(z.string().url().optional()),
});

export const publicEnv = publicEnvSchema.parse({
  NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  NEXT_PUBLIC_AD_PROVIDER: process.env.NEXT_PUBLIC_AD_PROVIDER,
  NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN,
  NEXT_PUBLIC_SENTRY_ENVIRONMENT: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
  NEXT_PUBLIC_FEEDBACK_URL: process.env.NEXT_PUBLIC_FEEDBACK_URL,
});

export const sentryEnvironment = publicEnv.NEXT_PUBLIC_SENTRY_ENVIRONMENT ?? process.env.NODE_ENV;

export const hasSupabase = Boolean(
  publicEnv.NEXT_PUBLIC_SUPABASE_URL && publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY,
);

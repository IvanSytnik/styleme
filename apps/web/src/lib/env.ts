/**
 * Runtime-validated environment for the web app.
 *
 * Validated by hand, not with zod (M2-09, PERF-01): this module reaches the
 * root bundle through Sentry's client instrumentation, so whatever it imports
 * loads on every page, and zod cannot be tree-shaken below ~23 KB gzip even
 * as `zod/mini`. The rules are the ones the zod schema had: a bad value
 * throws at startup, a missing one takes its default.
 *
 * Every variable reads '' as absent: Vercel, CI and the E2E config substitute
 * '' for an unset variable. Without this, an empty NEXT_PUBLIC_SUPABASE_URL
 * threw at import and took the whole app down instead of selecting the
 * dev-user fallback.
 *
 * Each `process.env.NEXT_PUBLIC_*` is spelled out in full: Next.js inlines
 * only literal accesses into the client bundle.
 */

const AD_PROVIDERS = ['dev', 'gpt', 'off'] as const;
type AdProvider = (typeof AD_PROVIDERS)[number];

export interface PublicEnv {
  NEXT_PUBLIC_API_URL: string;
  /** Public origin of the web app: canonical, hreflang and Open Graph URLs (M1-14). */
  NEXT_PUBLIC_SITE_URL: string;
  NEXT_PUBLIC_SUPABASE_URL?: string;
  NEXT_PUBLIC_SUPABASE_ANON_KEY?: string;
  /**
   * Day 6 (ADR-009): which rewarded-ad provider to use.
   *  - 'dev' — built-in 15s modal, no real ad. Default for development.
   *  - 'gpt' — Google Publisher Tag rewarded ads (requires Ad Manager
   *            approval; adapter is a skeleton until then).
   *  - 'off' — button renders as "Coming soon" (set this in production
   *            until GPT is live, so users can't farm credits via the
   *            dev modal).
   */
  NEXT_PUBLIC_AD_PROVIDER: AdProvider;
  /**
   * Wave E: Sentry error reporting. Optional; absent means reporting is off
   * (dev, E2E). Use the web project's DSN, not the api one.
   */
  NEXT_PUBLIC_SENTRY_DSN?: string;
  /** Defaults to NODE_ENV. Set per Vercel environment (production / preview). */
  NEXT_PUBLIC_SENTRY_ENVIRONMENT?: string;
  /** M1-11: where "Feedback" links go (a form, not a personal address). Unset = no links. */
  NEXT_PUBLIC_FEEDBACK_URL?: string;
}

const problems: string[] = [];

function present(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === '' ? undefined : value;
}

function url(name: string, raw: string | undefined): string | undefined {
  const value = present(raw);
  if (value === undefined) return undefined;
  let parsed: URL | undefined;
  try {
    parsed = new URL(value);
  } catch {
    parsed = undefined;
  }
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    problems.push(`${name}: not an http(s) URL`);
    return undefined;
  }
  return value;
}

function adProvider(raw: string | undefined): AdProvider {
  const value = present(raw);
  if (value === undefined) return 'dev';
  if ((AD_PROVIDERS as readonly string[]).includes(value)) return value as AdProvider;
  problems.push(`NEXT_PUBLIC_AD_PROVIDER: expected one of ${AD_PROVIDERS.join(', ')}`);
  return 'dev';
}

export const publicEnv: PublicEnv = {
  NEXT_PUBLIC_API_URL: url('NEXT_PUBLIC_API_URL', process.env.NEXT_PUBLIC_API_URL) ?? 'http://localhost:3001',
  NEXT_PUBLIC_SITE_URL:
    url('NEXT_PUBLIC_SITE_URL', process.env.NEXT_PUBLIC_SITE_URL) ?? 'https://styleme.sytnik-studio.com',
  NEXT_PUBLIC_SUPABASE_URL: url('NEXT_PUBLIC_SUPABASE_URL', process.env.NEXT_PUBLIC_SUPABASE_URL),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: present(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY),
  NEXT_PUBLIC_AD_PROVIDER: adProvider(process.env.NEXT_PUBLIC_AD_PROVIDER),
  NEXT_PUBLIC_SENTRY_DSN: url('NEXT_PUBLIC_SENTRY_DSN', process.env.NEXT_PUBLIC_SENTRY_DSN),
  NEXT_PUBLIC_SENTRY_ENVIRONMENT: present(process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT),
  NEXT_PUBLIC_FEEDBACK_URL: url('NEXT_PUBLIC_FEEDBACK_URL', process.env.NEXT_PUBLIC_FEEDBACK_URL),
};

if (problems.length > 0) {
  throw new Error(`Invalid public environment:\n  ${problems.join('\n  ')}`);
}

export const sentryEnvironment = publicEnv.NEXT_PUBLIC_SENTRY_ENVIRONMENT ?? process.env.NODE_ENV;

export const hasSupabase = Boolean(
  publicEnv.NEXT_PUBLIC_SUPABASE_URL && publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY,
);

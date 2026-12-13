import { withSentryConfig } from '@sentry/nextjs/config';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

import { assertNoProductionHosts } from '@styleme/shared/env-guard';

import { securityHeaders } from './src/lib/security-headers';

// Outside production builds (next dev, E2E), refuse to start against the
// production Supabase project (ADR-013). `next build` runs with
// NODE_ENV=production, so deploys are unaffected.
if (process.env.NODE_ENV !== 'production') {
  assertNoProductionHosts({ NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL });
}

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const nextConfig: NextConfig = {
  // Transpile workspace packages — shared types/constants live there.
  transpilePackages: ['@styleme/shared'],

  // M2-09 (PERF-01): bundle shared from its TypeScript source, not from the
  // CommonJS `dist` the api needs. Bundlers cannot drop unused exports from
  // CommonJS, so one client import of a constant pulled in every schema and
  // the whole CommonJS build of zod, its locale tables included (~100 KB gzip
  // on every page). From ES modules with `sideEffects: false` in shared's
  // package.json, only what is imported ships. Types still come from `dist`,
  // so `npm run build:shared` is still needed for typecheck.
  turbopack: {
    resolveAlias: {
      '@styleme/shared': '../../packages/shared/src/index.ts',
    },
  },

  reactStrictMode: true,

  // M1-17 (SEC-04): CSP, Permissions-Policy and friends on every response.
  // NEXT_PUBLIC_* are build-time values, so the policy matches the bundle.
  async headers() {
    return [
      {
        source: '/:path*',
        headers: securityHeaders({
          // `||`, not `??`: an empty value means unset, as in src/lib/env.ts.
          apiUrl: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001',
          supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
          sentryDsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
          isDev: process.env.NODE_ENV !== 'production',
        }),
      },
    ];
  },
};

// Wave E. Build-time only: injects the release and, when SENTRY_AUTH_TOKEN is
// set (Vercel production), uploads source maps so minified stack traces are
// readable. Without the token nothing is uploaded and the build still works.
// SENTRY_ORG / SENTRY_PROJECT are read from the environment by the plugin.
const hasSentryAuthToken = Boolean(process.env.SENTRY_AUTH_TOKEN);

export default withSentryConfig(withNextIntl(nextConfig), {
  authToken: process.env.SENTRY_AUTH_TOKEN,
  sourcemaps: { disable: !hasSentryAuthToken },
  telemetry: false,
  silent: !process.env.CI,
  // Tracing and Session Replay are not used (lib/sentry-config.ts); drop
  // their code from the client bundle.
  bundleSizeOptimizations: {
    excludeDebugStatements: true,
    excludeTracing: true,
    excludeReplayShadowDom: true,
    excludeReplayIframe: true,
    excludeReplayWorker: true,
  },
});

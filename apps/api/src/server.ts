/**
 * StyleMe API Server v3.1
 *
 * Process entry point: Sentry, guards, app (see app.ts), retention
 * schedule, listen.
 */

// Must stay the first import — see instrument.ts.
import { isSentryEnabled } from './instrument';

import { createApp } from './app';
import { env, hasSupabase, hasUpstash, isProd } from './env';
import { installProcessGuards } from './lib/process-guards';
import { startRetentionSchedule } from './lib/retention';
import { logger } from './logger';

installProcessGuards(logger);

const app = createApp();

// M1-09: erase results older than LIMITS.RESULT_RETENTION_DAYS.
startRetentionSchedule();

app.listen(env.PORT, () => {
  logger.info(
    {
      port: env.PORT,
      env: env.NODE_ENV,
      supabase: hasSupabase ? 'configured' : 'disabled (dev fallback)',
      upstash: hasUpstash ? 'configured' : 'in-memory (dev fallback)',
      sentry: isSentryEnabled ? 'enabled' : 'disabled (no SENTRY_DSN)',
      prod: isProd,
    },
    '🚀 StyleMe API v3.1 ready',
  );
});

export default app;

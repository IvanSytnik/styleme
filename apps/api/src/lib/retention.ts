/**
 * Result retention (M1-09, decision D-10): erase every generation's content
 * LIMITS.RESULT_RETENTION_DAYS after it was created. M1-11: also deletes
 * product events older than LIMITS.EVENT_RETENTION_DAYS.
 *
 * Runs inside the api process: shortly after start, then every
 * RETENTION_INTERVAL_MS. One instance on Render; sweeps are idempotent
 * (they select rows that still hold content), so an overlap with a second
 * instance would only repeat work. A sweep is bounded per run; whatever it
 * leaves is picked up by the next one.
 */
import { LIMITS } from '@styleme/shared';

import { deleteEventsCreatedBefore } from '../db/events';
import { DELETE_BATCH_SIZE, eraseGenerationsCreatedBefore } from '../db/generations';
import { logger } from '../logger';
import { supabaseAdmin } from './supabase';

export const RETENTION_FIRST_RUN_DELAY_MS = 60 * 1000;
export const RETENTION_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Upper bound on batches per sweep (= 2 000 rows). */
export const RETENTION_MAX_BATCHES = 20;

const DAY_MS = 24 * 60 * 60 * 1000;

export const retentionCutoff = (now: number): Date =>
  new Date(now - LIMITS.RESULT_RETENTION_DAYS * DAY_MS);

export const eventRetentionCutoff = (now: number): Date =>
  new Date(now - LIMITS.EVENT_RETENTION_DAYS * DAY_MS);

/** Erase expired results. Resolves to rows erased; never rejects. */
export async function runRetentionSweep(now: number = Date.now()): Promise<number> {
  const cutoff = retentionCutoff(now);
  let erased = 0;
  try {
    for (let batch = 0; batch < RETENTION_MAX_BATCHES; batch += 1) {
      const n = await eraseGenerationsCreatedBefore(cutoff, DELETE_BATCH_SIZE);
      erased += n;
      if (n < DELETE_BATCH_SIZE) break;
    }
    if (erased > 0) logger.info({ erased, cutoff }, '[retention] erased expired results');
  } catch (err) {
    logger.error({ err, erased, cutoff }, '[retention] sweep failed');
  }
  // M1-11: product events have their own, longer window (ADR-019).
  try {
    await deleteEventsCreatedBefore(eventRetentionCutoff(now));
  } catch (err) {
    logger.error({ err }, '[retention] event sweep failed');
  }
  return erased;
}

/**
 * Start the periodic sweep. No-op without Storage/DB access. Timers are
 * unref'd so they never keep the process alive. Returns a stop function.
 */
export function startRetentionSchedule(): () => void {
  if (!supabaseAdmin) return () => undefined;

  let running = false;
  const tick = (): void => {
    if (running) return;
    running = true;
    void runRetentionSweep().finally(() => {
      running = false;
    });
  };
  const first = setTimeout(tick, RETENTION_FIRST_RUN_DELAY_MS);
  const every = setInterval(tick, RETENTION_INTERVAL_MS);
  first.unref();
  every.unref();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}

/**
 * Product event log (M1-11, ADR-019, migration 20261204000200_events).
 *
 * Recording is fire-and-forget: an analytics write must never slow down or
 * fail a user's request, so `recordEvent` never rejects and failures are
 * logged at warn (not error: no Sentry event per dropped analytics row).
 * Without Supabase (dev) events are dropped silently.
 */
import type { EventName } from '@styleme/shared';

import { supabaseAdmin } from '../lib/supabase';
import { logger } from '../logger';

export type EventProps = Record<string, string | number | boolean>;

export interface RecordEventInput {
  name: EventName;
  userId: string | null;
  ref?: string;
  locale?: string;
  props?: EventProps;
}

/** Insert one event. Resolves to whether it was stored; never rejects. */
export async function recordEvent(input: RecordEventInput): Promise<boolean> {
  if (!supabaseAdmin) return false;
  try {
    const { error } = await supabaseAdmin.from('events').insert({
      name: input.name,
      user_id: input.userId,
      ref: input.ref ?? null,
      locale: input.locale ?? null,
      props: input.props ?? {},
    });
    if (error) throw error;
    return true;
  } catch (err) {
    logger.warn({ err, event: input.name }, '[events] insert failed (dropped)');
    return false;
  }
}

/** "Delete all my data": every event of the user. */
export async function deleteUserEvents(userId: string): Promise<void> {
  if (!supabaseAdmin) return;
  const { error } = await supabaseAdmin.from('events').delete().eq('user_id', userId);
  if (error) throw new Error('Event delete failed', { cause: error });
}

/** Retention: delete events created before `cutoff`. */
export async function deleteEventsCreatedBefore(cutoff: Date): Promise<void> {
  if (!supabaseAdmin) return;
  const { error } = await supabaseAdmin.from('events').delete().lt('created_at', cutoff.toISOString());
  if (error) throw new Error('Event retention delete failed', { cause: error });
}

'use client';

/**
 * First-party product events (M1-11, ADR-019).
 *
 * `track()` posts to the api's /api/events and never throws or blocks: a
 * lost analytics event must not affect the user. Every event carries the
 * page's `?ref=` (acquisition source) and UI locale. The ref is read once
 * from the landing URL and kept in memory only: no cookie or storage.
 *
 * `AnalyticsBridge` sends one `visit` per page load once a session exists,
 * since the api needs a user to attribute the event to.
 */
import { useEffect, useRef } from 'react';

import { EVENT_REF_PATTERN, type ClientEventInput } from '@styleme/shared';

import { api } from './api-client';
import { useAuth } from './auth-provider';

type EventWithoutContext = ClientEventInput extends infer E
  ? E extends ClientEventInput
    ? Omit<E, 'ref' | 'locale'>
    : never
  : never;

let landingRef: string | undefined;
let refRead = false;

function pageRef(): string | undefined {
  if (!refRead && typeof window !== 'undefined') {
    refRead = true;
    const raw = new URLSearchParams(window.location.search).get('ref') ?? undefined;
    // Only keep refs the api would accept; anything else is dropped here.
    // The pattern, not the schema: zod would load on every page (M2-09).
    landingRef = raw && EVENT_REF_PATTERN.test(raw) ? raw : undefined;
  }
  return landingRef;
}

function pageLocale(): ClientEventInput['locale'] {
  const lang = typeof document === 'undefined' ? '' : document.documentElement.lang;
  return lang === 'en' || lang === 'de' || lang === 'uk' || lang === 'ru' ? lang : undefined;
}

export function track(event: EventWithoutContext): void {
  const body = { ...event, ref: pageRef(), locale: pageLocale() } as ClientEventInput;
  api.trackEvent(body).catch(() => {
    // Dropped on purpose: analytics never surfaces errors to the user.
  });
}

/** Sends `visit` once per page load, after the session is ready. */
export function AnalyticsBridge(): null {
  const { isReady, authFailed } = useAuth();
  const sent = useRef(false);
  useEffect(() => {
    if (!isReady || authFailed || sent.current) return;
    sent.current = true;
    track({ name: 'visit' });
  }, [isReady, authFailed]);
  return null;
}

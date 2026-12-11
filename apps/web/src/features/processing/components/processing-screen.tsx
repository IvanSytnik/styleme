'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';

import { useRouter } from '@/i18n/navigation';
import { useAppStore } from '@/lib/app-store';
import { useAuth } from '@/lib/auth-provider';
import { describeError, limitReset } from '@/lib/error-messages';
import { ROUTES } from '@/lib/routes';
import { useStyleDisplayName } from '@/features/catalog/lib/use-style-display-name';

import {
  AUTH_FAILED_ERROR,
  launchGeneration,
  requeueGeneration,
  resumeGeneration,
  useGenerationRun,
  watchGeneration,
} from '../lib/generation-runner';

import styles from './processing-screen.module.css';

/**
 * Processing screen.
 *
 * Kicks off the transform mutation on mount. Dispatches to the correct
 * api method based on `mode` from the store (Day 4). Invalidates the
 * generations infinite query on success so the History screen picks
 * up the new row (Day 5).
 *
 * Day 7 (ADR-010): style subtitle now resolved via `useStyleDisplayName`
 * (shared with ResultScreen) instead of a local IIFE reading
 * `HAIRSTYLES_UI_BY_ID.get(id)?.name` -- that field no longer exists.
 *
 * Day 7 hotfix #7 (post-i18n bug report): fixed a real production bug
 * -- confirmed in dev logs -- where TWO full `/api/transform` requests
 * fired for a single generation, consuming two credits and calling
 * Replicate twice. Root cause: React Strict Mode (on by default in
 * Next.js App Router dev) intentionally double-invokes effects on
 * mount to help surface exactly this class of bug. The old guard,
 * `if (mutation.isIdle) mutation.mutate()`, is NOT sufficient: 
 * `useMutation`'s `status` updates asynchronously (via TanStack
 * Query's own internal state, not synchronously on `.mutate()` call),
 * so Strict Mode's second, synchronous effect invocation still sees
 * a closure where `mutation.isIdle` reads `true` -- the first call's
 * status transition to `pending` hasn't propagated yet. Both
 * invocations pass the guard and both fire a real `mutate()`.
 *
 * Fix: a `useRef` boolean guard. Refs are mutable and survive Strict
 * Mode's double effect invocation (the component instance itself is
 * not remounted between the two calls, only the effect body runs
 * twice) -- so the ref reliably blocks the second invocation
 * regardless of async mutation state. This is the standard React
 * pattern for "this side effect must run exactly once" (the
 * pre-hooks equivalent was a `didMountRef` on class components).
 *
 * This does NOT protect against every possible double-fire scenario
 * (e.g. two browser tabs, or a client retry after a dropped response)
 * -- true idempotency for those cases would need a client-generated
 * request ID deduplicated server-side. Tracked as a Future Improvement,
 * intentionally not bundled into this fix (different problem: this
 * fix is a React lifecycle bug, that would be an API-contract change).
 *
 * M1-14: the transform waits for a session and is not sent at all when
 * none could be started (`authFailed`, UX-13); "Try again" then retries
 * sign-in. The hint promises under a minute, then admits a slow start
 * after SLOW_HINT_AFTER_MS (UX-08: cold starts measured at 42 s before
 * the model even runs). A quota error says when free credits reset.
 *
 * M2-06 (FEAT-08, UX-04): served at /generating/:id. The transform itself
 * now lives in lib/generation-runner.ts, keyed by the id in the URL; this
 * screen fires the queued run once the session is ready, shows its state,
 * and replaces itself with /result/:id when it lands. That retires the
 * useMutation + hasFiredRef guard above: the runner fires a run at most
 * once whatever mounts, remounts or locale switches happen, and the api
 * refuses a repeated request id. Opened with no run in memory (a reload),
 * it resumes: polls the server for the outcome. "Try again" queues a new
 * run (new id) with the same photo; a resumed run has no photo to retry.
 */
const SLOW_HINT_AFTER_MS = 30_000;

export function ProcessingScreen({ id }: { id: string }): React.ReactElement {
  const t = useTranslations('processing');
  const tErrors = useTranslations('errors');
  const format = useFormatter();
  const router = useRouter();
  const currentPhoto = useAppStore((s) => s.image);
  const run = useGenerationRun(id);
  const { isReady, authFailed, retryAuth } = useAuth();
  const [slow, setSlow] = useState(false);

  const params = run?.params ?? null;
  const styleName = useStyleDisplayName({
    mode: params?.mode ?? null,
    styleId: params?.styleId ?? null,
    customPrompt: params?.customPrompt ?? null,
  });
  // The run's photo, while it is still the one in memory (not revoked).
  const photoUrl =
    run?.inputs && currentPhoto?.previewUrl === run.inputs.photoUrl ? run.inputs.photoUrl : null;
  const status = run?.status;

  useEffect(() => watchGeneration(id), [id]);

  // Fire (or resume) once a session exists: without a token the request
  // goes out anonymous and 401s (LESSONS_LEARNED #20).
  useEffect(() => {
    if (!isReady || authFailed) return;
    if (status === undefined) resumeGeneration(id);
    else if (status === 'queued') launchGeneration(id);
  }, [id, isReady, authFailed, status]);

  useEffect(() => {
    // Replace: Back from the result goes to the catalog, not to a spinner.
    if (status === 'done') router.replace(ROUTES.result(id));
  }, [id, status, router]);

  const pending = status === undefined || status === 'queued' || status === 'pending';
  useEffect(() => {
    if (!pending || authFailed) return;
    const timer = setTimeout(() => setSlow(true), SLOW_HINT_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [pending, authFailed]);

  const back = (): void => router.push(currentPhoto ? ROUTES.style : ROUTES.upload);

  if (status === 'lost') {
    return (
      <div className={styles.screen}>
        <div className={styles.errorBox}>
          <h2 className={styles.errorTitle}>{t('lostTitle')}</h2>
          <p className={styles.errorBody}>{t('lostBody')}</p>
          <div className={styles.errorActions}>
            <button type="button" className={styles.secondaryButton} onClick={back}>
              {t('backButton')}
            </button>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => router.push(ROUTES.history)}
            >
              {t('openHistory')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const runError = status === 'failed' ? run?.error : null;
  const shownError = runError ?? (isReady && authFailed && pending ? AUTH_FAILED_ERROR : null);

  if (shownError) {
    const err = describeError(shownError, tErrors);
    const reset = runError ? limitReset(runError) : null;
    const settledAt = run?.settledAt ?? 0;
    // Only a run that still has its photo can be sent again.
    const canRetry = err.retryable && (runError ? Boolean(run?.inputs) : true);
    return (
      <div className={styles.screen}>
        <div className={styles.errorBox}>
          <h2 className={styles.errorTitle}>{err.title}</h2>
          <p className={styles.errorBody}>{err.body}</p>
          {reset && (
            <p className={styles.errorBody}>
              {tErrors(`${reset.code}.resetsIn`, {
                when: format.relativeTime(settledAt + reset.seconds * 1000, settledAt),
              })}
            </p>
          )}
          <div className={styles.errorActions}>
            <button type="button" className={styles.secondaryButton} onClick={back}>
              {t('backButton')}
            </button>
            {canRetry && (
              <button
                type="button"
                className={styles.primaryButton}
                onClick={() => {
                  if (!runError) {
                    // The auth error: start a session, then the effect fires.
                    retryAuth();
                    return;
                  }
                  const next = requeueGeneration(id);
                  if (next) router.replace(ROUTES.generating(next));
                }}
              >
                {t('tryAgainButton')}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.screen}>
      <div className={styles.preview}>
        {photoUrl && <img src={photoUrl} alt={t('photoAlt')} />}
        <div className={styles.shimmer} aria-hidden="true" />
      </div>
      <h2 className={styles.title}>{t('title')}</h2>
      {styleName && <p className={styles.subtitle}>{styleName}</p>}
      <div className={styles.progressTrack}>
        <div className={styles.progressBar} aria-hidden="true" />
      </div>
      <p className={styles.hint} aria-live="polite">
        {slow ? t('hintSlow') : run?.resumed && !run.inputs ? t('resumeHint') : t('hint')}
      </p>
    </div>
  );
}

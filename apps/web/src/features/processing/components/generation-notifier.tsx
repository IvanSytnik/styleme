'use client';

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { useRouter } from '@/i18n/navigation';
import { useAuth } from '@/lib/auth-provider';
import { describeError } from '@/lib/error-messages';
import { ROUTES } from '@/lib/routes';

import {
  isGenerationWatched,
  onGenerationSettled,
  pendingGenerationIds,
  resumeGeneration,
} from '../lib/generation-runner';

/**
 * Renders nothing (M2-06, UX-04). Two jobs, on every screen:
 *
 *  - When a generation finishes while its processing screen is not open
 *    (the user went to History, home, or back), say so with a toast and a
 *    link, instead of the old forced jump to the result screen.
 *  - After a reload, pick up the generations the previous page load had in
 *    flight (sessionStorage), so their results are not silently lost.
 */
export function GenerationNotifier(): null {
  const t = useTranslations('processing');
  const tErrors = useTranslations('errors');
  const router = useRouter();
  const { isReady, authFailed } = useAuth();

  useEffect(
    () =>
      onGenerationSettled((run) => {
        if (isGenerationWatched(run.id)) return;
        if (run.status === 'done') {
          toast.success(t('readyToast'), {
            action: { label: t('viewResult'), onClick: () => router.push(ROUTES.result(run.id)) },
          });
        } else if (run.status === 'failed') {
          toast.error(describeError(run.error, tErrors).title);
        }
        // 'lost': nothing to show or open; History has whatever did finish.
      }),
    [t, tErrors, router],
  );

  useEffect(() => {
    if (!isReady || authFailed) return;
    for (const id of pendingGenerationIds()) resumeGeneration(id);
  }, [isReady, authFailed]);

  return null;
}

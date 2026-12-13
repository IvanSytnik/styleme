'use client';

/**
 * Error boundary for every screen under /[locale] (Wave E). Sits inside the
 * locale layout, so i18n, theme and auth providers are still mounted.
 * Errors in the layout itself fall through to app/global-error.tsx.
 */

import * as Sentry from '@sentry/nextjs';
import { useTranslations } from 'next-intl';
import { useEffect } from 'react';

import styles from './error.module.css';

interface Props {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}

export default function LocaleError({ error, unstable_retry }: Props): React.ReactElement {
  const t = useTranslations('errors');

  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <main className={styles.box} role="alert">
      <h1 className={styles.title}>{t('generic.title')}</h1>
      <p className={styles.body}>{t('boundary.body')}</p>
      <button type="button" className={styles.retry} onClick={() => unstable_retry()}>
        {t('boundary.retry')}
      </button>
    </main>
  );
}

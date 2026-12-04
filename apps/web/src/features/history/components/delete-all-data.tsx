'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { useDeleteAllGenerations } from '../api/use-delete-all-generations';

import styles from './delete-all-data.module.css';

/**
 * Two-step "Delete all my data" control at the end of History (M1-09,
 * GDPR Art. 17). Same confirm pattern as the per-item delete.
 */
export function DeleteAllData(): React.ReactElement {
  const t = useTranslations('history');
  const del = useDeleteAllGenerations();
  const [confirming, setConfirming] = useState(false);

  return (
    <section className={styles.zone} aria-labelledby="delete-all-title">
      <h3 id="delete-all-title" className={styles.title}>
        {t('deleteAll.button')}
      </h3>
      <p className={styles.explain}>{t('deleteAll.explain')}</p>
      <div className={styles.actions}>
        <button
          type="button"
          className={confirming ? styles.confirm : styles.button}
          disabled={del.isPending}
          aria-live="polite"
          onClick={() => {
            if (!confirming) {
              setConfirming(true);
              return;
            }
            del.mutate(undefined, { onSettled: () => setConfirming(false) });
          }}
        >
          {del.isPending
            ? t('deleteAll.deleting')
            : confirming
              ? t('deleteAll.confirm')
              : t('deleteAll.button')}
        </button>
        {confirming && !del.isPending && (
          <button type="button" className={styles.cancel} onClick={() => setConfirming(false)}>
            {t('cancel')}
          </button>
        )}
      </div>
    </section>
  );
}

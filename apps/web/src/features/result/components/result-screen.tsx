'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { useRouter } from '@/i18n/navigation';
import { track } from '@/lib/analytics';
import { useAppStore } from '@/lib/app-store';
import { publicEnv } from '@/lib/env';
import { ROUTES } from '@/lib/routes';
import {
  fetchResultBlob,
  resultFileName,
  saveBlob,
  toShareFile,
  useCanShareFiles,
} from '@/lib/result-image';
import { useStyleDisplayName } from '@/features/catalog/lib/use-style-display-name';

import { useResult } from '../api/use-result';
import { ResultImage } from './result-image';
import styles from './result-screen.module.css';

/**
 * Result screen — side-by-side before/after.
 * Actions: download, share (Web Share API), try another, start over.
 *
 * Day 7 (ADR-010 / D3): style name no longer comes from the store
 * (`resultStyleName` removed) — resolved via `useStyleDisplayName` from
 * the same `mode` / `selectedStyleId` / `customPrompt` fields
 * ProcessingScreen used to kick off this same generation. These fields
 * survive the processing → result transition (only `reset()` clears
 * them, and reset() is only called by explicit user actions below).
 *
 * M1-08: download checks that it really got an image and reports failure
 * instead of saving an error body; Share is offered only where the browser
 * can share the file (the old desktop fallback copied a link to a private
 * photo that expires within the hour); a failed image shows a placeholder.
 *
 * M2-06: served at /result/:id and fed by useResult(id) instead of store
 * fields: the run this tab made, or the server's row after a reload or from
 * a link. The style name comes from that generation's own parameters, not
 * from the catalog's current selection. Without the photo in memory there
 * is no "before" (the after image is shown alone) and no "Try another
 * style" (that needs the photo).
 */
export function ResultScreen({ id }: { id: string }): React.ReactElement {
  const t = useTranslations('result');
  const router = useRouter();
  const hasPhoto = useAppStore((s) => s.image !== null);
  const reset = useAppStore((s) => s.reset);
  const result = useResult(id);
  const { resultUrl, photoUrl } = result;

  const styleName = useStyleDisplayName(result);

  const canShareFiles = useCanShareFiles();
  const [sharing, setSharing] = useState(false);
  const [imageUnavailable, setImageUnavailable] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  async function handleDownload(): Promise<void> {
    if (!resultUrl) return;
    setActionError(null);
    try {
      saveBlob(await fetchResultBlob(resultUrl), resultFileName(styleName ?? 'result'));
      track({ name: 'download', from: 'result' });
    } catch {
      setActionError(t('downloadFailed'));
    }
  }

  async function handleShare(): Promise<void> {
    if (!resultUrl) return;
    setActionError(null);
    setSharing(true);
    try {
      const file = toShareFile(await fetchResultBlob(resultUrl));
      await navigator.share({
        files: [file],
        title: t('shareTitle'),
        text: styleName ? t('shareTextWithStyle', { styleName }) : t('shareTextGeneric'),
      });
      track({ name: 'share', from: 'result' });
    } catch (err) {
      // The user closing the share sheet is not an error.
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setActionError(t('shareFailed'));
      }
    } finally {
      setSharing(false);
    }
  }

  function startOver(): void {
    reset();
    router.push(ROUTES.upload);
  }

  if (result.status === 'loading') {
    return <div className={styles.screen} aria-busy="true" />;
  }

  if (result.status !== 'ready') {
    return (
      <div className={styles.screen}>
        <p>{result.status === 'missing' ? t('noResult') : t('loadFailed')}</p>
        {result.status === 'error' && (
          <button type="button" className={styles.secondaryButton} onClick={result.refetch}>
            {t('tryAgain')}
          </button>
        )}
        <button type="button" className={styles.primaryButton} onClick={startOver}>
          {t('startOver')}
        </button>
      </div>
    );
  }

  return (
    <div className={styles.screen}>
      <header className={styles.header}>
        <h2 className={styles.title}>{t('title')}</h2>
        {styleName && <p className={styles.subtitle}>{styleName}</p>}
      </header>

      <div className={photoUrl ? styles.compare : styles.single}>
        {photoUrl && (
          <figure className={styles.figure}>
            <img src={photoUrl} alt={t('beforeAlt')} />
            <figcaption className={styles.caption}>{t('before')}</figcaption>
          </figure>
        )}
        <figure className={styles.figure}>
          <ResultImage
            src={resultUrl}
            alt={t('afterAlt')}
            unavailableText={t('imageUnavailable')}
            onUnavailable={() => setImageUnavailable(true)}
          />
          <figcaption className={`${styles.caption} ${styles.captionAfter}`}>{t('after')}</figcaption>
        </figure>
      </div>

      <div className={styles.actions}>
        {canShareFiles && (
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={handleShare}
            disabled={sharing || imageUnavailable || !resultUrl}
          >
            {sharing ? t('sharing') : t('share')}
          </button>
        )}
        <button
          type="button"
          className={styles.primaryButton}
          onClick={handleDownload}
          disabled={imageUnavailable || !resultUrl}
        >
          {t('download')}
        </button>
      </div>
      {actionError && (
        <p className={styles.actionError} role="status">
          {actionError}
        </p>
      )}

      <div className={styles.secondaryActions}>
        {hasPhoto && (
          <button type="button" className={styles.linkButton} onClick={() => router.push(ROUTES.style)}>
            {t('tryAnotherStyle')}
          </button>
        )}
        <button type="button" className={styles.linkButton} onClick={startOver}>
          {t('useAnotherPhoto')}
        </button>
        {publicEnv.NEXT_PUBLIC_FEEDBACK_URL && (
          <a
            className={styles.linkButton}
            href={publicEnv.NEXT_PUBLIC_FEEDBACK_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('feedback')}
          </a>
        )}
      </div>
    </div>
  );
}

'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';

import type { Generation } from '@styleme/shared';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';

import { track } from '@/lib/analytics';
import { useAppStore } from '@/lib/app-store';
import {
  fetchResultBlob,
  resultFileName,
  saveBlob,
  toShareFile,
  useCanShareFiles,
} from '@/lib/result-image';
import { useStyleDisplayName } from '@/features/catalog/lib/use-style-display-name';
import { ResultImage } from '@/features/result/components/result-image';

import { useDeleteGeneration } from '../api/use-delete-generation';
import type { GenerationListPage } from '@styleme/shared';
import { useRegenerate } from '../lib/regenerate';
import { relativeTime } from '../lib/relative-time';

import styles from './history-detail-screen.module.css';

/**
 * HistoryDetailScreen (Day 5, ADR-008).
 *
 * Reads the target generation directly from the React Query cache —
 * infinite-query pages are already there when we come from the list.
 * If cache is cold (rare — e.g. deep link once URL routing lands),
 * we fall back to a "not found" state.
 *
 * Actions: Regenerate, Download, Share (Web Share API), Delete.
 *
 * Day 7 (ADR-010 / D3) FIX: same bug as history-card.tsx — this screen
 * used to render `generation.styleName` directly (title, share text,
 * download filename). Fixed via `useStyleDisplayName`. Also: `mode`
 * badge and all button/status strings moved to i18n (`history.*`);
 * `relativeTime` now called with the active locale.
 *
 * M1-08: same download/share/placeholder rules as ResultScreen (see
 * lib/result-image.ts). An expired image disables Download and Share;
 * Regenerate and Delete still work.
 */
export function HistoryDetailScreen(): React.ReactElement {
  const t = useTranslations('history');
  const locale = useLocale();
  const id = useAppStore((s) => s.detailGenerationId);
  const setScreen = useAppStore((s) => s.setScreen);
  const setDetailGenerationId = useAppStore((s) => s.setDetailGenerationId);
  const qc = useQueryClient();

  const generation = useMemo<Generation | null>(() => {
    if (!id) return null;
    const data =
      qc.getQueryData<InfiniteData<GenerationListPage>>(['generations', 'infinite']);
    if (!data) return null;
    for (const page of data.pages) {
      const found = page.items.find((g) => g.id === id);
      if (found) return found;
    }
    return null;
  }, [id, qc]);

  const regenerate = useRegenerate();
  const del = useDeleteGeneration();

  const canShareFiles = useCanShareFiles();
  const [sharing, setSharing] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Hooks must run unconditionally — call before the `!generation` early
  // return below, using safe defaults when generation is null.
  const resolvedName = useStyleDisplayName({
    mode: generation?.mode ?? null,
    styleId: generation?.styleId ?? null,
    customPrompt: generation?.customPrompt ?? null,
  });
  const displayName = resolvedName ?? t('customStyleFallback');

  function goBack(): void {
    setDetailGenerationId(null);
    setScreen('history');
  }

  const resultUrl = generation?.resultUrl ?? null;
  const imageAvailable = resultUrl !== null && !imageFailed;

  async function handleDownload(): Promise<void> {
    if (!resultUrl) return;
    setActionError(null);
    try {
      saveBlob(await fetchResultBlob(resultUrl), resultFileName(displayName));
      track({ name: 'download', from: 'history' });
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
        text: t('shareText', { styleName: displayName }),
      });
      track({ name: 'share', from: 'history' });
    } catch (err) {
      // The user closing the share sheet is not an error.
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setActionError(t('shareFailed'));
      }
    } finally {
      setSharing(false);
    }
  }

  function handleRegenerate(): void {
    if (!generation) return;
    regenerate(generation);
  }

  function handleDelete(): void {
    if (!generation) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    del.mutate(generation.id, {
      onSuccess: () => goBack(),
    });
  }

  if (!generation) {
    return (
      <section className={styles.screen}>
        <button type="button" className={styles.backButton} onClick={goBack}>
          {t('back')}
        </button>
        <p className={styles.notFound}>{t('notFound')}</p>
      </section>
    );
  }

  return (
    <section className={styles.screen}>
      <header className={styles.header}>
        <button type="button" className={styles.backButton} onClick={goBack}>
          {t('back')}
        </button>
        <div className={styles.titleBlock}>
          <h2 className={styles.title}>{displayName}</h2>
          <p className={styles.subtitle}>
            <span className={styles.modeBadge}>{t(`modeBadge.${generation.mode}`)}</span>
            <span>{relativeTime(generation.createdAt, locale)}</span>
          </p>
        </div>
      </header>

      <div className={styles.imageWrap}>
        <ResultImage
          src={generation.resultUrl}
          alt={displayName}
          unavailableText={t('imageUnavailable')}
          className={styles.image}
          onUnavailable={() => setImageFailed(true)}
        />
      </div>

      <div className={styles.actions}>
        <button
          type="button"
          className={styles.primaryButton}
          onClick={handleRegenerate}
        >
          {t('regenerate')}
        </button>
        <button
          type="button"
          className={styles.secondaryButton}
          onClick={handleDownload}
          disabled={!imageAvailable}
        >
          {t('download')}
        </button>
        {canShareFiles && (
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={handleShare}
            disabled={!imageAvailable || sharing}
          >
            {sharing ? t('sharing') : t('share')}
          </button>
        )}
      </div>
      {actionError && (
        <p className={styles.actionError} role="status">
          {actionError}
        </p>
      )}

      <div className={styles.dangerZone}>
        <button
          type="button"
          className={confirmDelete ? styles.dangerConfirm : styles.dangerButton}
          onClick={handleDelete}
          disabled={del.isPending}
          aria-live="polite"
        >
          {del.isPending
            ? t('deleting')
            : confirmDelete
              ? t('confirmDelete')
              : t('delete')}
        </button>
        {confirmDelete && !del.isPending && (
          <button
            type="button"
            className={styles.dangerCancel}
            onClick={() => setConfirmDelete(false)}
          >
            {t('cancel')}
          </button>
        )}
      </div>
    </section>
  );
}

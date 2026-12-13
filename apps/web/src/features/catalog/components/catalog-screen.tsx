'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';

import { useRouter } from '@/i18n/navigation';
import { useAppStore } from '@/lib/app-store';
import { ROUTES } from '@/lib/routes';

import { GalleryView } from './gallery-view';
import { ModeSelector, type CatalogMode } from './mode-selector';

import styles from './catalog-screen.module.css';

// M2-09 (PERF-01): the gallery opens first; the other two modes load on
// demand. The custom prompt form brings zod and react-hook-form, which
// would otherwise ship with every visit to /style.
const loadCustomPromptView = () => import('./custom-prompt-view');
const loadReferencePhotoView = () => import('./reference-photo-view');
const ModeLoading = () => <div aria-busy="true" />;
const CustomPromptView = dynamic(() => loadCustomPromptView().then((m) => m.CustomPromptView), {
  loading: ModeLoading,
});
const ReferencePhotoView = dynamic(() => loadReferencePhotoView().then((m) => m.ReferencePhotoView), {
  loading: ModeLoading,
});

/**
 * Catalog screen — Day 4 (ADR-007) two-tier layout.
 *
 * Top tier: mode selector (gallery / describe / reference) — input modality.
 * Lower tier (only inside gallery): gender tabs — content category.
 *
 * The old Day 3 catalog jammed Women/Men next to Custom/Reference in one
 * row, which mixes axes. This split keeps "how I choose" separate from
 * "what I'm choosing among" and scales cleanly when we add Trending/Saved.
 *
 * Day 7: back-button label + aria-label moved to i18n (`catalog.*`).
 * M2-06: served at /style. The photo lives only in memory, so after a
 * reload (or a link opened cold) there is nothing to style: back to /.
 * M2-09: the custom and reference modes are split into their own chunks.
 */
export function CatalogScreen(): React.ReactElement {
  const t = useTranslations('catalog');
  const image = useAppStore((s) => s.image);
  const router = useRouter();
  const [mode, setMode] = useState<CatalogMode>('gallery');

  useEffect(() => {
    if (!image) router.replace(ROUTES.upload);
  }, [image, router]);

  // Fetch the other modes once the browser is idle, so switching is instant
  // without making them part of the first load.
  useEffect(() => {
    const prefetch = () => {
      void loadCustomPromptView();
      void loadReferencePhotoView();
    };
    if (typeof window.requestIdleCallback === 'function') {
      const handle = window.requestIdleCallback(prefetch, { timeout: 3000 });
      return () => window.cancelIdleCallback(handle);
    }
    const timer = window.setTimeout(prefetch, 1500);
    return () => window.clearTimeout(timer);
  }, []);

  if (!image) return <div className={styles.screen} aria-busy="true" />;

  return (
    <div className={styles.screen}>
      <ModeSelector value={mode} onChange={setMode} />

      <div className={styles.body}>
        {mode === 'gallery' && <GalleryView />}
        {mode === 'custom' && <CustomPromptView />}
        {mode === 'reference' && <ReferencePhotoView />}
      </div>

      <footer className={styles.footer}>
        <button
          type="button"
          className={styles.backButton}
          onClick={() => router.push(ROUTES.upload)}
          aria-label={t('backToPhotoAriaLabel')}
        >
          {t('backToPhoto')}
        </button>

        <div className={styles.photoPreview} aria-hidden="true">
          <img src={image.previewUrl} alt="" />
        </div>

        {/* Right slot intentionally left blank — each view owns its own
            primary CTA (Generate / Try this style / Try this hairstyle). */}
        <span className={styles.footerSpacer} aria-hidden="true" />
      </footer>
    </div>
  );
}

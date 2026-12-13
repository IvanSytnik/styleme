'use client';

import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';

import { useAppStore } from '@/lib/app-store';
import { ImageDecodeError, resizeImage } from '@/lib/image-resize';
import { isHeic, SOURCE_ACCEPT, validateSourceFile } from '@/lib/validate-source-file';
import { useStartGeneration } from '@/features/processing/lib/use-start-generation';

import styles from './reference-photo-view.module.css';

/**
 * Reference photo view (Day 4).
 *
 * User uploads a second image showing the desired hairstyle. We client-side
 * resize it via Canvas (self-contained — same algorithm as the upload
 * screen but inline to avoid tight coupling). Then set the reference blob
 * in store + mode + navigate to processing.
 *
 * Content validation (face detection, NSFW) is OUT OF SCOPE for Day 4 —
 * backlogged for Day 9 alongside NSFW moderation on the primary photo.
 *
 * Day 7: strings moved to i18n (`catalog.reference.*`).
 */
export function ReferencePhotoView(): React.ReactElement {
  const t = useTranslations('catalog.reference');
  const referenceImage = useAppStore((s) => s.referenceImage);
  const setReferenceImage = useAppStore((s) => s.setReferenceImage);
  const startGeneration = useStartGeneration();

  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);

  const processFile = useCallback(
    async (file: File): Promise<void> => {
      const problem = validateSourceFile(file);
      if (problem === 'unsupportedFormat') {
        toast.error(t('unsupportedFormat'));
        return;
      }
      if (problem === 'tooLarge') {
        toast.error(t('tooLarge'));
        return;
      }

      setIsProcessing(true);
      try {
        // Same decode + resize as the main photo (M1-15: also HEIC-aware).
        const { blob } = await resizeImage(file);
        const previewUrl = URL.createObjectURL(blob);
        setReferenceImage({ previewUrl, blob });
      } catch (err) {
        console.error('[reference-photo] resize failed', err);
        toast.error(err instanceof ImageDecodeError && isHeic(file) ? t('heicUnsupported') : t('processing'));
      } finally {
        setIsProcessing(false);
      }
    },
    [setReferenceImage, t],
  );

  const onDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>): void => {
      e.preventDefault();
      setIsDragging(false);
      const file = e.dataTransfer.files[0];
      if (file) void processFile(file);
    },
    [processFile],
  );

  const onDragOver = useCallback((e: React.DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const onDragLeave = useCallback((): void => setIsDragging(false), []);

  const onFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>): void => {
      const file = e.target.files?.[0];
      if (file) void processFile(file);
    },
    [processFile],
  );

  const onSubmit = useCallback((): void => {
    if (!referenceImage) return;
    startGeneration({ mode: 'reference', styleId: null, customPrompt: null });
  }, [referenceImage, startGeneration]);

  const canSubmit = !!referenceImage && !isProcessing;

  return (
    <div className={styles.root}>
      <p className={styles.intro}>{t('intro')}</p>

      <div
        className={`${styles.dropzone} ${isDragging ? styles.dragging : ''} ${referenceImage ? styles.hasPreview : ''}`}
        onDrop={onDrop}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onClick={() => inputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        aria-label={t('uploadAriaLabel')}
      >
        <input
          ref={inputRef}
          type="file"
          accept={SOURCE_ACCEPT}
          onChange={onFileChange}
          className={styles.fileInput}
          aria-hidden="true"
          tabIndex={-1}
        />

        {referenceImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={referenceImage.previewUrl}
            alt={t('previewAlt')}
            className={styles.preview}
          />
        ) : isProcessing ? (
          <span className={styles.placeholder}>{t('processingImage')}</span>
        ) : (
          <>
            <span className={styles.icon} aria-hidden="true">
              📸
            </span>
            <span className={styles.placeholder}>{t('dropHint')}</span>
            <span className={styles.hint}>{t('sizeHint')}</span>
          </>
        )}
      </div>

      <button
        type="button"
        className={styles.submit}
        disabled={!canSubmit}
        onClick={onSubmit}
      >
        {t('submit')}
      </button>
    </div>
  );
}

'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';

import { useRouter } from '@/i18n/navigation';
import { track } from '@/lib/analytics';
import { ImageDecodeError, resizeImage } from '@/lib/image-resize';
import { useAppStore } from '@/lib/app-store';
import { ROUTES } from '@/lib/routes';
import { isHeic, SOURCE_ACCEPT, validateSourceFile } from '@/lib/validate-source-file';

import { CameraModal, canUseCamera } from './camera-modal';
import styles from './upload-screen.module.css';

/**
 * Upload screen — entry point.
 * Accepts file via:
 *   - drag/drop onto the dropzone
 *   - click to open file picker
 *   - dedicated "Take photo" button (uses capture attribute on mobile, falls back to picker on desktop)
 *
 * On success, image is resized client-side and committed to the app store,
 * then we navigate to the catalog screen.
 *
 * Day 7: strings moved to i18n (`upload.*`).
 * M1-15: "Take a photo" opens the in-app camera (CameraModal) wherever
 * getUserMedia works; the native capture input is the fallback (no API,
 * insecure origin, or the camera failed). HEIC is accepted; if this browser
 * can't decode it, the error says so instead of a generic failure.
 */
/** How the main photo arrived (the `upload` event's `source`, M1-11). */
type UploadSource = 'file' | 'drop' | 'camera' | 'native_camera';

export function UploadScreen(): React.ReactElement {
  const t = useTranslations('upload');
  const setImage = useAppStore((s) => s.setImage);
  const router = useRouter();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);

  async function handleFile(file: File, source: UploadSource): Promise<void> {
    setError(null);

    const problem = validateSourceFile(file);
    if (problem === 'unsupportedFormat') {
      setError(t('invalidFile'));
      return;
    }
    if (problem === 'tooLarge') {
      setError(t('tooLarge'));
      return;
    }

    setIsProcessing(true);
    try {
      const resized = await resizeImage(file);
      const previewUrl = URL.createObjectURL(resized.blob);
      setImage({
        file,
        previewUrl,
        blob: resized.blob,
        width: resized.width,
        height: resized.height,
      });
      router.push(ROUTES.style);
      track({ name: 'upload', source });
    } catch (err) {
      // resizeImage() throws English diagnostics (decode/encode failures);
      // the user only ever sees the dictionary text (UX-03).
      setError(err instanceof ImageDecodeError && isHeic(file) ? t('heicUnsupported') : t('genericError'));
    } finally {
      setIsProcessing(false);
    }
  }

  function onFileChange(source: UploadSource) {
    return (e: React.ChangeEvent<HTMLInputElement>): void => {
      const file = e.target.files?.[0];
      if (file) void handleFile(file, source);
      // Reset input so re-selecting the same file fires onChange again.
      e.target.value = '';
    };
  }

  function onDrop(e: React.DragEvent<HTMLDivElement>): void {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFile(file, 'drop');
  }

  return (
    <div className={styles.screen}>
      <header className={styles.header}>
        <h1 className={styles.title}>
          {t('titlePrefix')}
          <span className={styles.titleAccent}>{t('titleAccent')}</span>
        </h1>
        <p className={styles.subtitle}>{t('subtitle')}</p>
      </header>

      <div
        className={`${styles.dropzone} ${isDragging ? styles.dropzoneActive : ''} ${
          isProcessing ? styles.dropzoneBusy : ''
        }`}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={onDrop}
        onClick={() => fileInputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
        }}
        aria-label={t('uploadAriaLabel')}
        aria-busy={isProcessing}
      >
        <div className={styles.dropzoneIcon} aria-hidden="true">
          ⬆
        </div>
        <p className={styles.dropzoneTitle}>
          {isProcessing ? t('preparing') : t('dropHint')}
        </p>
        <p className={styles.dropzoneHint}>{t('sizeHint')}</p>
      </div>

      <div className={styles.actions}>
        <button
          type="button"
          className={styles.secondaryButton}
          onClick={() => {
            if (canUseCamera()) setCameraOpen(true);
            else cameraInputRef.current?.click();
          }}
          disabled={isProcessing}
        >
          <span aria-hidden="true">📷</span> {t('takePhoto')}
        </button>
      </div>

      {error && <p className={styles.error}>{error}</p>}

      <input
        ref={fileInputRef}
        type="file"
        accept={SOURCE_ACCEPT}
        data-testid="photo-file-input"
        onChange={onFileChange('file')}
        className={styles.hiddenInput}
        aria-hidden="true"
        tabIndex={-1}
      />

      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="user"
        data-testid="photo-camera-input"
        onChange={onFileChange('native_camera')}
        className={styles.hiddenInput}
        aria-hidden="true"
        tabIndex={-1}
      />

      {cameraOpen && (
        <CameraModal
          onClose={() => setCameraOpen(false)}
          onCapture={(file) => {
            setCameraOpen(false);
            void handleFile(file, 'camera');
          }}
          onFallback={() => {
            setCameraOpen(false);
            cameraInputRef.current?.click();
          }}
        />
      )}

      <p className={styles.privacy}>{t('privacy')}</p>
    </div>
  );
}

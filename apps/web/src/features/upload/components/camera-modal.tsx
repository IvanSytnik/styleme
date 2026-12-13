'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';

import { LIMITS } from '@styleme/shared';

import { useIsClient } from '@/lib/use-is-client';

import styles from './camera-modal.module.css';

/**
 * In-app camera (M1-15, FEAT-04): a live front-camera preview via
 * getUserMedia, on desktop and mobile alike. Before this, "Take a photo"
 * on desktop just opened the file picker.
 *
 * - The preview is mirrored and cropped to 3:4, and so is the captured
 *   photo: people judge a hairstyle the way they see themselves in a
 *   mirror, and the photo is exactly what they framed.
 * - Capture → review (Retake / Use photo) → `onCapture(file)`; the caller
 *   runs the same validate + resize pipeline as a picked file.
 * - When the camera can't start (permission denied, no camera, in use),
 *   the dialog says why and offers `onFallback` (the native picker /
 *   OS camera).
 * - The stream is stopped on close and unmount, so the camera light goes
 *   off as soon as the dialog closes.
 *
 * Portaled to <body> with an SSR guard (LESSONS_LEARNED #13).
 */

type CameraProblem = 'denied' | 'notFound' | 'failed';

type Phase =
  | { kind: 'starting' }
  | { kind: 'live' }
  | { kind: 'review'; file: File; url: string }
  | { kind: 'error'; problem: CameraProblem };

/** Ask for up to this many pixels on the long side; resize caps it anyway. */
const IDEAL_EDGE = 1920;

/** The stage's width / height (3:4 portrait, as in camera-modal.module.css). */
const FRAME_ASPECT = 3 / 4;

/**
 * The centred FRAME_ASPECT crop of a video frame: what `object-fit: cover`
 * shows in the stage, so the photo is exactly what the user framed.
 */
export function coverCrop(width: number, height: number): { sx: number; sy: number; sw: number; sh: number } {
  if (width / height > FRAME_ASPECT) {
    const sw = Math.round(height * FRAME_ASPECT);
    return { sx: Math.round((width - sw) / 2), sy: 0, sw, sh: height };
  }
  const sh = Math.round(width / FRAME_ASPECT);
  return { sx: 0, sy: Math.round((height - sh) / 2), sw: width, sh };
}

/** True where getUserMedia can work: a browser with the API, over HTTPS or localhost. */
export function canUseCamera(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  );
}

function classify(err: unknown): CameraProblem {
  const name = err instanceof DOMException || err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'notFound';
  return 'failed';
}

interface Props {
  onCapture: (file: File) => void;
  onFallback: () => void;
  onClose: () => void;
}

export function CameraModal({ onCapture, onFallback, onClose }: Props): React.ReactElement | null {
  const t = useTranslations('upload.camera');
  const mounted = useIsClient();
  const titleId = useId();

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'starting' });

  // Start the camera once; stop every track on unmount.
  useEffect(() => {
    let cancelled = false;
    navigator.mediaDevices
      .getUserMedia({
        audio: false,
        video: { facingMode: 'user', width: { ideal: IDEAL_EDGE }, height: { ideal: IDEAL_EDGE } },
      })
      .then(async (stream) => {
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {});
        }
        if (!cancelled) setPhase({ kind: 'live' });
      })
      .catch((err: unknown) => {
        console.warn('[camera] getUserMedia failed', err);
        if (!cancelled) setPhase({ kind: 'error', problem: classify(err) });
      });

    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
  }, []);

  // Free the review image's object URL when it is replaced or the dialog closes.
  const reviewUrl = phase.kind === 'review' ? phase.url : null;
  useEffect(() => {
    if (!reviewUrl) return;
    return () => URL.revokeObjectURL(reviewUrl);
  }, [reviewUrl]);

  // Lock page scroll; Escape closes.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  // Keep keyboard focus on the main action of each phase.
  useEffect(() => {
    primaryRef.current?.focus();
  }, [phase.kind]);

  const capture = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0) return;
    const { sx, sy, sw, sh } = coverCrop(video.videoWidth, video.videoHeight);
    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setPhase({ kind: 'error', problem: 'failed' });
      return;
    }
    // Same crop and mirroring as the preview.
    ctx.translate(sw, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          setPhase({ kind: 'error', problem: 'failed' });
          return;
        }
        const file = new File([blob], `camera-${Date.now()}.jpg`, { type: 'image/jpeg' });
        setPhase({ kind: 'review', file, url: URL.createObjectURL(blob) });
      },
      'image/jpeg',
      LIMITS.JPEG_QUALITY / 100,
    );
  }, []);

  if (!mounted) return null;

  const showVideo = phase.kind === 'starting' || phase.kind === 'live';

  const dialog = (
    <div className={styles.backdrop} role="presentation">
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className={styles.head}>
          <h2 id={titleId} className={styles.title}>
            {t('title')}
          </h2>
          <button type="button" className={styles.close} onClick={onClose} aria-label={t('close')}>
            ✕
          </button>
        </div>

        <div className={styles.stage}>
          {/* Always mounted while starting/live so the stream has a target. */}
          <video
            ref={videoRef}
            className={styles.video}
            hidden={!showVideo}
            playsInline
            muted
            autoPlay
            aria-label={t('previewAriaLabel')}
          />
          {phase.kind === 'starting' && <p className={styles.status}>{t('starting')}</p>}
          {phase.kind === 'review' && (
            // eslint-disable-next-line @next/next/no-img-element
            <img className={styles.still} src={phase.url} alt={t('reviewAlt')} />
          )}
          {phase.kind === 'error' && (
            <p className={styles.problem} role="alert">
              {t(`problem.${phase.problem}`)}
            </p>
          )}
        </div>

        <div className={styles.actions}>
          {phase.kind === 'live' && (
            <button ref={primaryRef} type="button" className={styles.shutter} onClick={capture}>
              {t('capture')}
            </button>
          )}
          {phase.kind === 'review' && (
            <>
              <button type="button" className={styles.secondary} onClick={() => setPhase({ kind: 'live' })}>
                {t('retake')}
              </button>
              <button
                ref={primaryRef}
                type="button"
                className={styles.primary}
                onClick={() => onCapture(phase.file)}
              >
                {t('usePhoto')}
              </button>
            </>
          )}
          {phase.kind === 'error' && (
            <button ref={primaryRef} type="button" className={styles.primary} onClick={onFallback}>
              {t('chooseInstead')}
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(dialog, document.body);
}

'use client';

import { useState } from 'react';

import styles from './result-image.module.css';

interface Props {
  /** null = the image is known to be gone (expired legacy row). */
  src: string | null;
  alt: string;
  /** Shown, and announced, instead of a broken-image glyph. */
  unavailableText: string;
  className?: string;
  loading?: 'lazy' | 'eager';
  /** Called once when the image fails to load. */
  onUnavailable?: () => void;
}

/**
 * A generated image that degrades to a placeholder (M1-08, audit F-05 /
 * UX-09) instead of a broken glyph that collapses the layout. Used by the
 * result screen and by history (card + detail).
 */
export function ResultImage(props: Props): React.ReactElement {
  // Remount per src so a new (e.g. re-signed) URL gets a fresh attempt.
  return <ResultImageInner key={props.src ?? 'none'} {...props} />;
}

function ResultImageInner({
  src,
  alt,
  unavailableText,
  className,
  loading,
  onUnavailable,
}: Props): React.ReactElement {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <div className={`${styles.placeholder} ${className ?? ''}`} role="img" aria-label={unavailableText}>
        <span className={styles.icon} aria-hidden="true">
          ⌁
        </span>
        <span className={styles.text}>{unavailableText}</span>
      </div>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      className={className}
      loading={loading}
      decoding="async"
      onError={() => {
        setFailed(true);
        onUnavailable?.();
      }}
    />
  );
}

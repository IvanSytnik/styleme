/**
 * Download / share helpers for generated images (M1-08, audit F-04 / FEAT-02).
 *
 * Result URLs are short-lived signed Storage URLs (or, for legacy rows,
 * Replicate URLs that die after ~1 h). The old handlers never checked
 * `res.ok`, so an expired URL was saved as a ".jpg" containing an error
 * body, and the desktop "share" fallback copied a link to a private photo
 * that stopped working within the hour. Now:
 *  - a fetch that is not an image is an error the UI reports;
 *  - sharing is offered only where the browser can share the FILE itself.
 */
import { useSyncExternalStore } from 'react';

/** The image could not be fetched as an image (expired, missing, network). */
export class ResultImageUnavailableError extends Error {
  constructor(reason: string) {
    super(`Result image unavailable: ${reason}`);
    this.name = 'ResultImageUnavailableError';
  }
}

export async function fetchResultBlob(url: string): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch (err) {
    throw new ResultImageUnavailableError(err instanceof Error ? err.message : 'network error');
  }
  if (!res.ok) throw new ResultImageUnavailableError(`HTTP ${res.status}`);
  const blob = await res.blob();
  if (!blob.type.startsWith('image/')) {
    throw new ResultImageUnavailableError(`unexpected content type "${blob.type}"`);
  }
  return blob;
}

/** Save a blob through a temporary <a download>. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** Lower-case, dash-separated file name for a download: `styleme-<label>.jpg`. */
export const resultFileName = (label: string): string =>
  `styleme-${label.trim().replace(/\s+/g, '-').toLowerCase() || 'result'}.jpg`;

export function toShareFile(blob: Blob): File {
  return new File([blob], 'styleme-result.jpg', { type: blob.type || 'image/jpeg' });
}

let canShareFilesCache: boolean | undefined;
function detectCanShareFiles(): boolean {
  if (canShareFilesCache === undefined) {
    const probe = new File([new Uint8Array(1)], 'probe.jpg', { type: 'image/jpeg' });
    canShareFilesCache =
      typeof navigator.share === 'function' && navigator.canShare?.({ files: [probe] }) === true;
  }
  return canShareFilesCache;
}

const NOOP_UNSUBSCRIBE = (): void => {};
const subscribeNever = (): (() => void) => NOOP_UNSUBSCRIBE;
const getServerSnapshot = (): boolean => false;

/**
 * Whether the Web Share API can share an image FILE here (mobile, Safari,
 * Chrome on Windows/ChromeOS). `false` on the server and during hydration.
 */
export function useCanShareFiles(): boolean {
  return useSyncExternalStore(subscribeNever, detectCanShareFiles, getServerSnapshot);
}

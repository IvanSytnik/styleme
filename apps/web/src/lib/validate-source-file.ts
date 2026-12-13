import { ACCEPTED_MIME_TYPES, LIMITS } from '@styleme/shared';

/**
 * Stable, machine-readable reasons a picked file is rejected. Screens map
 * these to their own i18n namespace — the helper stays presentation-free.
 */
export type SourceFileError = 'unsupportedFormat' | 'tooLarge';

/**
 * HEIC/HEIF (iPhone camera default) is accepted as a *source*: the client
 * re-encodes every photo to JPEG before upload, so the api never sees it
 * (M1-15, FEAT-05). Whether it decodes depends on the browser — Safari
 * does, Chrome and Firefox don't — see ImageDecodeError in image-resize.
 */
const HEIC_MIME_TYPES = ['image/heic', 'image/heif'] as const;
const HEIC_EXTENSION = /\.hei[cf]$/i;

/** What the pickers offer: the upload formats plus HEIC. */
export const SOURCE_ACCEPT = [...ACCEPTED_MIME_TYPES, ...HEIC_MIME_TYPES, '.heic', '.heif'].join(',');

/** Windows and some Chrome builds report an empty type for .heic files. */
export function isHeic(file: File): boolean {
  return (
    (HEIC_MIME_TYPES as readonly string[]).includes(file.type) ||
    (file.type === '' && HEIC_EXTENSION.test(file.name))
  );
}

/**
 * Validates a user-picked file BEFORE client-side resize.
 *
 * Single source of truth for both the primary upload screen and the
 * reference-photo view, which previously disagreed on both the MIME
 * allowlist and the size ceiling. Returns null when the file is acceptable.
 *
 * Discriminates via explicit checks rather than letting the resize step fail
 * later (LESSONS_LEARNED: explicit discriminators beat heuristics).
 */
export function validateSourceFile(file: File): SourceFileError | null {
  if (!(ACCEPTED_MIME_TYPES as readonly string[]).includes(file.type) && !isHeic(file)) {
    return 'unsupportedFormat';
  }
  if (file.size > LIMITS.MAX_SOURCE_SIZE_BYTES) {
    return 'tooLarge';
  }
  return null;
}

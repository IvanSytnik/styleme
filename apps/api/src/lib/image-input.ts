/**
 * Uploaded image → JPEG for the model (M1-04, SEC-05).
 *
 * The multer fileFilter only sees the MIME type the client declared, so it
 * cannot stop an SVG labelled image/jpeg, a truncated file or a decompression
 * bomb. Here the bytes themselves are checked before anything is decoded:
 *
 *  1. Header only (`metadata()`): the format must be in ACCEPTED_IMAGE_FORMATS
 *     and width × height must stay within LIMITS.MAX_INPUT_PIXELS.
 *  2. Full decode with the same pixel ceiling (`limitInputPixels`), so a
 *     header that lies about its size still cannot blow up memory.
 *
 * Every failure is a client error: 400 INVALID_IMAGE, with the sharp error
 * kept as `cause` for logs only.
 */
import sharp from 'sharp';

import { ACCEPTED_IMAGE_FORMATS, ERROR_CODES, LIMITS } from '@styleme/shared';

import { HttpError } from '../middleware/error-handler';

const SHARP_INPUT_OPTIONS = { limitInputPixels: LIMITS.MAX_INPUT_PIXELS } as const;

const invalidImage = (message: string, cause?: unknown): HttpError =>
  new HttpError(400, ERROR_CODES.INVALID_IMAGE, message, undefined, cause);

function isAcceptedFormat(format: string | undefined): boolean {
  return format !== undefined && (ACCEPTED_IMAGE_FORMATS as readonly string[]).includes(format);
}

/** Validate an uploaded image and re-encode it as an upright JPEG ≤ MAX_IMAGE_DIMENSION. */
export async function prepareImage(buffer: Buffer): Promise<Buffer> {
  const metadata = await sharp(buffer, SHARP_INPUT_OPTIONS)
    .metadata()
    .catch((err: unknown) => {
      throw invalidImage('Image could not be read', err);
    });

  if (!isAcceptedFormat(metadata.format)) {
    throw invalidImage('Unsupported image format');
  }
  const { width, height } = metadata;
  if (!width || !height) {
    throw invalidImage('Image has no dimensions');
  }
  if (width * height > LIMITS.MAX_INPUT_PIXELS) {
    throw invalidImage('Image dimensions are too large');
  }

  try {
    return await sharp(buffer, SHARP_INPUT_OPTIONS)
      .rotate()
      .resize(LIMITS.MAX_IMAGE_DIMENSION, LIMITS.MAX_IMAGE_DIMENSION, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({ quality: LIMITS.JPEG_QUALITY })
      .toBuffer();
  } catch (err) {
    throw invalidImage('Image could not be decoded', err);
  }
}

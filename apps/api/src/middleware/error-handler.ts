/**
 * Centralized error handler.
 *
 * Converts any thrown error into the shared ApiResponse envelope.
 * In production, internal messages are never leaked — clients see only
 * stable codes and generic messages. Detailed errors stay in logs.
 *
 * Day 8 Wave 2b: multer 2.x upload errors (MulterError) and our own
 * UnsupportedMimeError are now mapped to stable envelope codes instead of
 * falling through to a generic 500. Previously an oversized upload or a
 * bad MIME returned 500 INTERNAL_ERROR with no actionable client code.
 *
 * M1-04 (SEC-06): express.json() failures (malformed JSON, body over
 * LIMITS.MAX_JSON_BODY_BYTES) are client errors and answer 400 / 413
 * instead of a generic 500.
 *
 * Wave E: every 5xx is logged at error level here, and only here, so each one
 * becomes exactly one Sentry event (instrument.ts). Throw sites that wrap a
 * lower-level failure pass it as `cause` instead of logging it themselves.
 */
import type { ErrorRequestHandler } from 'express';
import { MulterError } from 'multer';
import { ERROR_CODES, type ApiError, type ApiResponse, type ErrorCode } from '@styleme/shared';
import { isProd } from '../env';
import { logger } from '../logger';

/**
 * Retry-After sent with every 503 (M1-04). 503s mean a dependency we must
 * not run without (Redis) is failing; a short hint keeps well-behaved
 * clients from hammering it.
 */
export const SERVICE_UNAVAILABLE_RETRY_AFTER_SECONDS = 30;

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
    /** The underlying failure, for logs and Sentry only — never sent to the client. */
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'HttpError';
  }
}

/**
 * Runs an operation on a dependency the request must not proceed without
 * (Redis: quota, caps, ad sessions) and turns its failure into 503
 * SERVICE_UNAVAILABLE, with the failure as cause (M1-05). HttpErrors pass
 * through untouched. Before this, billing answered a Redis outage with a
 * bare 500.
 */
export async function failClosed<T>(op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(
      503,
      ERROR_CODES.SERVICE_UNAVAILABLE,
      'Service temporarily unavailable. Please try again shortly.',
      undefined,
      err,
    );
  }
}

/**
 * Thrown by the multer fileFilter when an upload's MIME type is not in the
 * allowlist. A dedicated class lets the error handler discriminate by type
 * (instanceof) rather than by matching a magic string in `message`
 * (LESSONS_LEARNED: "explicit discriminators beat heuristics").
 */
export class UnsupportedMimeError extends Error {
  constructor(public readonly mimetype: string) {
    super(`Unsupported MIME type: ${mimetype}`);
    this.name = 'UnsupportedMimeError';
  }
}

/**
 * Map a multer MulterError.code to our stable envelope. Only a subset can
 * occur given our config (single/fields + fileSize limit); the rest fall
 * back to VALIDATION_FAILED so the client still gets a 4xx, never a 500.
 */
function mapMulterError(err: MulterError): {
  status: number;
  code: ErrorCode;
  message: string;
} {
  switch (err.code) {
    case 'LIMIT_FILE_SIZE':
      return {
        status: 413,
        code: ERROR_CODES.FILE_TOO_LARGE,
        message: 'File is too large',
      };
    case 'LIMIT_UNEXPECTED_FILE':
      return {
        status: 400,
        code: ERROR_CODES.VALIDATION_FAILED,
        message: 'Unexpected file field',
      };
    default:
      // LIMIT_FILE_COUNT, LIMIT_PART_COUNT, LIMIT_FIELD_* — not reachable
      // with our current config, but guard against a 500 regardless.
      return {
        status: 400,
        code: ERROR_CODES.VALIDATION_FAILED,
        message: 'Invalid upload',
      };
  }
}

/**
 * Errors raised by express.json() (body-parser / raw-body). They are
 * http-errors instances carrying a documented `type` discriminator
 * ('entity.parse.failed', 'entity.too.large', 'charset.unsupported', ...),
 * the HTTP status it implies, and `expose` (true for 4xx). We match on
 * those fields, never on `message`.
 */
interface BodyParserError extends Error {
  type: string;
  status: number;
  expose: boolean;
}

function isBodyParserError(err: unknown): err is BodyParserError {
  if (!(err instanceof Error)) return false;
  const candidate = err as Partial<BodyParserError>;
  return (
    typeof candidate.type === 'string' &&
    typeof candidate.status === 'number' &&
    typeof candidate.expose === 'boolean'
  );
}

function mapBodyParserError(err: BodyParserError): {
  status: number;
  code: ErrorCode;
  message: string;
} {
  if (err.type === 'entity.too.large') {
    return { status: 413, code: ERROR_CODES.VALIDATION_FAILED, message: 'Request body is too large' };
  }
  if (err.status >= 400 && err.status < 500) {
    return { status: err.status, code: ERROR_CODES.VALIDATION_FAILED, message: 'Malformed request body' };
  }
  return { status: 500, code: ERROR_CODES.INTERNAL_ERROR, message: 'Internal server error' };
}

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  // Already-sent response: can't recover, just log.
  if (res.headersSent) {
    logger.error({ err, reqId: req.id }, '[errorHandler] headers already sent');
    return;
  }

  if (err instanceof HttpError) {
    if (err.status >= 500) {
      logger.error(
        { err, reqId: req.id, userId: req.user?.id, path: req.path, method: req.method, code: err.code },
        '[errorHandler] server error',
      );
    }
    if (err.status === 503) {
      res.setHeader('Retry-After', String(SERVICE_UNAVAILABLE_RETRY_AFTER_SECONDS));
    }
    const retryAfter = err.details?.retryAfterSeconds;
    if (err.status === 429 && typeof retryAfter === 'number' && retryAfter > 0) {
      res.setHeader('Retry-After', String(Math.ceil(retryAfter)));
    }
    const apiError: ApiError = {
      code: err.code,
      message: err.message,
      ...(err.details ? { details: err.details } : {}),
    };
    res.status(err.status).json({ success: false, error: apiError } satisfies ApiResponse);
    return;
  }

  // express.json(): malformed or oversized JSON body.
  if (isBodyParserError(err)) {
    const mapped = mapBodyParserError(err);
    if (mapped.status >= 500) {
      logger.error({ err, reqId: req.id, path: req.path, method: req.method }, '[errorHandler] body parser error');
    } else {
      logger.warn({ reqId: req.id, bodyParserType: err.type }, '[errorHandler] request body rejected');
    }
    res.status(mapped.status).json({
      success: false,
      error: { code: mapped.code, message: mapped.message },
    } satisfies ApiResponse);
    return;
  }

  // multer 2.x: file-size / field-count / parse errors.
  if (err instanceof MulterError) {
    const mapped = mapMulterError(err);
    logger.warn(
      { reqId: req.id, multerCode: err.code, field: err.field },
      '[errorHandler] multer upload rejected',
    );
    res.status(mapped.status).json({
      success: false,
      error: { code: mapped.code, message: mapped.message },
    } satisfies ApiResponse);
    return;
  }

  // Our fileFilter rejection.
  if (err instanceof UnsupportedMimeError) {
    logger.warn(
      { reqId: req.id, mimetype: err.mimetype },
      '[errorHandler] unsupported upload mime',
    );
    res.status(400).json({
      success: false,
      error: {
        code: ERROR_CODES.UNSUPPORTED_MIME,
        message: 'Unsupported file type. Use JPEG, PNG or WebP.',
      },
    } satisfies ApiResponse);
    return;
  }

  // Unknown / unexpected error: log full details, return generic to client.
  logger.error(
    { err, reqId: req.id, userId: req.user?.id, path: req.path, method: req.method },
    '[errorHandler] unhandled',
  );
  const message = isProd ? 'Internal server error' : (err as Error).message ?? 'Internal server error';
  res.status(500).json({
    success: false,
    error: { code: ERROR_CODES.INTERNAL_ERROR, message },
  } satisfies ApiResponse);
};

/**
 * Cross-cutting constants. Both web and api must import from here.
 */

export const LIMITS = {
  /**
   * Server-side limit on the RESIZED payload that reaches the API (multer).
   * Not the limit the user experiences — see MAX_SOURCE_SIZE_BYTES.
   */
  MAX_FILE_SIZE_BYTES: 2 * 1024 * 1024,
  /**
   * Client-side memory guard on the ORIGINAL file the user picks, BEFORE
   * the client-side Canvas resize. This is NOT the upload limit: the browser
   * downscales the image to MAX_IMAGE_DIMENSION and the server receives
   * ~100–300 KB. This ceiling exists only to stop createImageBitmap from
   * exhausting memory on an enormous source (RAW-converted JPEG,
   * uncompressed PNG). 25 MB covers essentially every real phone/camera
   * photo while still rejecting anomalies.
   */
  MAX_SOURCE_SIZE_BYTES: 25 * 1024 * 1024,
  MAX_IMAGE_DIMENSION: 1024,
  /**
   * Server-side ceiling on decoded pixels (width × height) of an uploaded
   * image, checked from the header before sharp decodes it. The web client
   * always sends ≤ MAX_IMAGE_DIMENSION², so this only bounds direct API
   * callers: 2 MB of PNG can declare ~64 MP and cost ~80 MB RSS to decode
   * (revision 2026-10-31, SEC-05). 16.7 MP keeps a generous margin.
   */
  MAX_INPUT_PIXELS: 4096 * 4096,
  JPEG_QUALITY: 90,
  /**
   * Custom prompt length bounds (Day 4, ADR-007).
   */
  MIN_CUSTOM_PROMPT_LENGTH: 10,
  MAX_CUSTOM_PROMPT_LENGTH: 200,
  MAX_JSON_BODY_BYTES: 256 * 1024,
  /**
   * Server-side budget for one image generation upstream, 429 retries and
   * their waits included (M1-04, UX-01). On expiry the prediction is
   * cancelled and the request answers 504 UPSTREAM_FAILED; no credit is
   * consumed. A normal nano-banana run takes ~10–30 s.
   */
  UPSTREAM_DEADLINE_MS: 90_000,
  /**
   * Server-side budget for copying a result into Storage (download from
   * Replicate, re-encode, upload). On expiry the result is still returned,
   * by its upstream URL, and the row is saved without a storage path.
   */
  PERSIST_RESULT_TIMEOUT_MS: 15_000,
  /** Largest generated image the API will copy into Storage (= bucket limit). */
  MAX_RESULT_BYTES: 20 * 1024 * 1024,
  /** Lifetime of the signed URLs the API hands out for stored results. */
  RESULT_SIGNED_URL_TTL_SECONDS: 60 * 60,
  /**
   * Results (image + prompt) are erased this many days after creation
   * (decision D-10); a content-free billing stub of the row remains.
   */
  RESULT_RETENTION_DAYS: 30,
  /** Product events (M1-11, ADR-019) are deleted after this many days. */
  EVENT_RETENTION_DAYS: 90,
  /**
   * Client-side ceiling on a transform request. Must exceed
   * UPSTREAM_DEADLINE_MS + PERSIST_RESULT_TIMEOUT_MS by enough to cover an
   * API cold start (~45 s on the Render free tier), upload and the DB write,
   * so that in practice the server answers first and this only fires when
   * the API itself is unreachable or stalled.
   */
  TRANSFORM_CLIENT_TIMEOUT_MS: 170_000,
  /**
   * M2-06: how long a transform's request id stays claimed and its outcome
   * readable (GET /api/transform/status/:id), so a page reloaded mid-run can
   * pick the result up. Well above TRANSFORM_CLIENT_TIMEOUT_MS.
   */
  TRANSFORM_REQUEST_TTL_SECONDS: 60 * 60,
  /** M2-06: how often a resumed page asks for a transform's outcome. */
  TRANSFORM_STATUS_POLL_MS: 3_000,
} as const;

export const QUOTA = {
  /** Free generations per day per user. */
  FREE_DAILY: 3,
  /** Max rewarded credits a single user can accumulate. */
  MAX_REWARDED_BALANCE: 50,
  /** Rewarded credits expire this many days after grant. */
  REWARD_TTL_DAYS: 7,
} as const;

/**
 * Rewarded-ad flow (Day 6, ADR-009).
 *
 * Web rewarded ads have NO server-side verification (SSV is AdMob/mobile
 * only). These parameters make fraud expensive and cap blast radius:
 * worst-case farmed value = MAX_VIEWS_PER_DAY * $0.04 = $0.40/user/day,
 * throttled further by the transform rate limit downstream.
 */
export const AD_REWARDS = {
  /** Credits granted per completed view. */
  CREDITS_PER_VIEW: 1,
  /** Max rewarded views per user per UTC day. */
  MAX_VIEWS_PER_DAY: 10,
  /** Minimum seconds between session issue and claim (≈ ad duration). */
  MIN_WATCH_SECONDS: 15,
  /** Nonce lifetime — claim after this is rejected. */
  SESSION_TTL_SECONDS: 300,
  /**
   * Max ad sessions (nonces) a user may start per UTC day (M1-05). Bounds
   * how many nonces a script can hold at once; claims are capped
   * separately, and atomically, by MAX_VIEWS_PER_DAY.
   */
  MAX_SESSIONS_PER_DAY: 20,
} as const;

export const RATE_LIMITS = {
  TRANSFORM_PER_USER_PER_HOUR: 10,
  /**
   * Generations per client network per UTC day, all users together (M1-05,
   * ADR-020). Anonymous identities are free to mint, so the per-user quota
   * alone does not bound spend; this does. IPv6 counts per /64. The api can
   * override it with TRANSFORM_PER_IP_PER_DAY (e.g. 1 to prove it on prod).
   */
  TRANSFORM_PER_IP_PER_DAY: 30,
  /**
   * Generations per UTC day for the whole service: the daily budget breaker
   * (M2-00, ADR-021, decision D-3). 300 × ~$0.039 ≈ $11.70/day. The api can
   * override it with TRANSFORM_GLOBAL_PER_DAY; 0 is the kill switch.
   */
  TRANSFORM_GLOBAL_PER_DAY: 300,
  API_PER_IP_PER_MINUTE: 60,
  AUTH_PER_IP_PER_HOUR: 20,
} as const;

export const ACCEPTED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export type AcceptedMimeType = (typeof ACCEPTED_MIME_TYPES)[number];

/**
 * Decoded formats the API accepts, as sharp names them in
 * `metadata().format`. Mirrors ACCEPTED_MIME_TYPES, but is checked against
 * the bytes: the multipart MIME type is whatever the client claims.
 */
export const ACCEPTED_IMAGE_FORMATS = ['jpeg', 'png', 'webp'] as const;

export const ERROR_CODES = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  INVALID_IMAGE: 'INVALID_IMAGE',
  INVALID_STYLE_ID: 'INVALID_STYLE_ID',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  UNSUPPORTED_MIME: 'UNSUPPORTED_MIME',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  /** No such route, or a resource the caller cannot see. */
  NOT_FOUND: 'NOT_FOUND',
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED',
  RATE_LIMITED: 'RATE_LIMITED',
  UPSTREAM_FAILED: 'UPSTREAM_FAILED',
  /** A dependency we must not run without (Redis) is failing; safe to retry. */
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  CONFIG_MISSING: 'CONFIG_MISSING',
  NOT_IMPLEMENTED: 'NOT_IMPLEMENTED',
  /** Day 6: ad session nonce missing/expired/foreign/too-early/reused. */
  AD_SESSION_INVALID: 'AD_SESSION_INVALID',
  /** Day 6: user hit MAX_VIEWS_PER_DAY. */
  AD_CAP_REACHED: 'AD_CAP_REACHED',
  /** M1-05: the client's network used up today's generations (TRANSFORM_PER_IP_PER_DAY). */
  DAILY_LIMIT_REACHED: 'DAILY_LIMIT_REACHED',
  /** M2-00: the service's free capacity for today is used up (TRANSFORM_GLOBAL_PER_DAY). */
  CAPACITY_REACHED: 'CAPACITY_REACHED',
  /** M2-06: a transform with this request id was already sent. */
  DUPLICATE_REQUEST: 'DUPLICATE_REQUEST',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/**
 * Accepted `?ref=` acquisition source on product events (M1-11, ADR-019).
 * A plain regex so the web can check a ref without loading zod (M2-09);
 * `clientEventSchema` validates with the same pattern.
 */
export const EVENT_REF_PATTERN = /^[a-z0-9_-]{1,32}$/i;

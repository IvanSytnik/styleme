/**
 * Typed API client.
 *
 * - Business endpoints (`/api/*`) use the shared envelope `ApiResponse<T>`.
 * - System endpoints (`/health`) return a plain object.
 * - Bearer token (Supabase JWT) attached automatically when available.
 *
 * Day 6: + startAdSession; grantReward now claims a server-issued nonce.
 * M1-04 (UX-01): transform requests carry a client-side timeout
 * (LIMITS.TRANSFORM_CLIENT_TIMEOUT_MS). When it fires, the caller gets a
 * retryable UPSTREAM_FAILED instead of a spinner that never ends.
 * M1-13 (UX-03): a request that never reached the server (offline, DNS,
 * CORS) throws NETWORK_ERROR, so the UI can say so in the user's language.
 * M2-06: transforms send a client-chosen requestId; getTransformStatus reads
 * its outcome after a reload, getGeneration serves deep links.
 */

import { ERROR_CODES, LIMITS } from '@styleme/shared';
import type {
  AdSession,
  ApiResponse,
  BillingBalance,
  ClientEventInput,
  DeleteAllGenerationsResult,
  ErrorCode,
  Generation,
  GenerationListPage,
  HairstyleListItem,
  HealthCheckResponse,
  TransformResult,
  TransformStatus,
} from '@styleme/shared';

import { getAuthToken } from './auth-provider';
import { publicEnv } from './env';

/** Codes the client raises itself; never sent by the api. */
export const CLIENT_ERROR_CODES = {
  NETWORK_ERROR: 'NETWORK_ERROR',
  /** No session could be started (see auth-provider `authFailed`). */
  AUTH_FAILED: 'AUTH_FAILED',
} as const;
export type ClientErrorCode = (typeof CLIENT_ERROR_CODES)[keyof typeof CLIENT_ERROR_CODES];

export class ApiClientError extends Error {
  readonly code: ErrorCode | ClientErrorCode | string;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(opts: { code: string; message: string; status: number; details?: Record<string, unknown> }) {
    super(opts.message);
    this.name = 'ApiClientError';
    this.code = opts.code;
    this.status = opts.status;
    this.details = opts.details;
  }
}

interface RequestOptions extends Omit<RequestInit, 'signal'> {
  /** Abort the request (body included) after this many ms. */
  timeoutMs?: number;
}

function timeoutError(timeoutMs: number): ApiClientError {
  return new ApiClientError({
    code: ERROR_CODES.UPSTREAM_FAILED,
    message: 'The request timed out',
    status: 0,
    details: { timeoutMs },
  });
}

async function fetchJson(
  path: string,
  init: RequestOptions = {},
): Promise<{ res: Response; body: unknown }> {
  const { timeoutMs, ...fetchInit } = init;
  const url = `${publicEnv.NEXT_PUBLIC_API_URL}${path}`;
  const token = getAuthToken();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...((fetchInit.headers as Record<string, string>) ?? {}),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const signal = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);

  let res: Response;
  try {
    res = await fetch(url, { ...fetchInit, headers, signal });
  } catch (err) {
    if (timeoutMs !== undefined && signal?.aborted) throw timeoutError(timeoutMs);
    // fetch() rejects only when no response arrived at all.
    throw new ApiClientError({
      code: CLIENT_ERROR_CODES.NETWORK_ERROR,
      message: err instanceof Error ? err.message : 'Network request failed',
      status: 0,
    });
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    // The timeout also covers reading the body.
    if (timeoutMs !== undefined && signal?.aborted) throw timeoutError(timeoutMs);
    throw new ApiClientError({
      code: 'INTERNAL_ERROR',
      message: 'Failed to parse server response',
      status: res.status,
    });
  }

  return { res, body };
}

async function request<T>(path: string, init?: RequestOptions): Promise<T> {
  const { res, body } = await fetchJson(path, init);
  const envelope = body as ApiResponse<T> | null;
  if (!res.ok || !envelope || envelope.success !== true) {
    throw new ApiClientError({
      code: envelope?.error?.code ?? 'INTERNAL_ERROR',
      message: envelope?.error?.message ?? `Request failed: ${res.status}`,
      status: res.status,
      details: envelope?.error?.details,
    });
  }
  if (envelope.data === undefined) {
    throw new ApiClientError({
      code: 'INTERNAL_ERROR',
      message: 'Server returned success without data',
      status: res.status,
    });
  }
  return envelope.data;
}

async function requestPlain<T>(path: string, init?: RequestOptions): Promise<T> {
  const { res, body } = await fetchJson(path, init);
  if (!res.ok) {
    throw new ApiClientError({
      code: 'INTERNAL_ERROR',
      message: `Request failed: ${res.status}`,
      status: res.status,
    });
  }
  return body as T;
}

export const api = {
  health: () => requestPlain<HealthCheckResponse>('/health'),

  listHairstyles: (gender?: 'male' | 'female') => {
    const qs = gender ? `?gender=${gender}` : '';
    return request<HairstyleListItem[]>(`/api/hairstyles${qs}`);
  },

  getBalance: () => request<BillingBalance>('/api/billing/balance'),

  /** M1-11: one product event; keepalive so it survives navigation. */
  trackEvent: (event: ClientEventInput) =>
    request<{ accepted: true }>('/api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
      keepalive: true,
    }),

  // ==========================================================================
  // Day 6 — rewarded ads
  // ==========================================================================

  /** Mint a rewarded-ad session nonce. Throws AD_CAP_REACHED at daily cap. */
  startAdSession: () =>
    request<AdSession>('/api/billing/ad-session', { method: 'POST' }),

  /** Claim a completed session. Server verifies user-binding, min watch
   *  time, daily cap, and burns the nonce atomically. */
  grantReward: (nonce: string) =>
    request<BillingBalance>('/api/billing/grant-reward', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nonce }),
    }),

  // Transforms wait on the model: bounded so a stalled API never leaves the
  // processing screen spinning (the API's own deadline normally fires first).
  transformByStyleId: (image: Blob, styleId: number, requestId: string) => {
    const fd = new FormData();
    fd.append('image', image);
    fd.append('styleId', String(styleId));
    fd.append('requestId', requestId);
    return request<TransformResult>('/api/transform', {
      method: 'POST',
      body: fd,
      timeoutMs: LIMITS.TRANSFORM_CLIENT_TIMEOUT_MS,
    });
  },

  transformCustom: (image: Blob, hairstyle: string, requestId: string) => {
    const fd = new FormData();
    fd.append('image', image);
    fd.append('hairstyle', hairstyle);
    fd.append('requestId', requestId);
    return request<TransformResult>('/api/transform/custom', {
      method: 'POST',
      body: fd,
      timeoutMs: LIMITS.TRANSFORM_CLIENT_TIMEOUT_MS,
    });
  },

  transformWithReference: (image: Blob, reference: Blob, requestId: string) => {
    const fd = new FormData();
    fd.append('image', image);
    fd.append('reference', reference);
    fd.append('requestId', requestId);
    return request<TransformResult>('/api/transform/reference', {
      method: 'POST',
      body: fd,
      timeoutMs: LIMITS.TRANSFORM_CLIENT_TIMEOUT_MS,
    });
  },

  /** M2-06: outcome of a transform by its request id; 404 = never seen. */
  getTransformStatus: (requestId: string) =>
    request<TransformStatus>(`/api/transform/status/${encodeURIComponent(requestId)}`),

  getGeneration: (id: string) => request<Generation>(`/api/generations/${encodeURIComponent(id)}`),

  listGenerations: (opts: { cursor?: string; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (opts.cursor) params.set('cursor', opts.cursor);
    if (opts.limit) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return request<GenerationListPage>(`/api/generations${qs ? `?${qs}` : ''}`);
  },

  deleteGeneration: (id: string) =>
    request<{ deleted: true }>(`/api/generations/${id}`, { method: 'DELETE' }),

  /** M1-09: erase all of the caller's results (images + prompts). */
  deleteAllGenerations: () =>
    request<DeleteAllGenerationsResult>('/api/generations', { method: 'DELETE' }),
};

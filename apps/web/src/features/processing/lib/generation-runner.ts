/**
 * Generation runner (M2-06, FEAT-08 / UX-04).
 *
 * Owns every transform the tab has started, OUTSIDE React: module state, not
 * component state. Screens subscribe by id (useGenerationRun). This is what
 * makes the flow survive what used to break it:
 *
 *  - Strict Mode, remounts and a locale switch (which remounts the whole
 *    [locale] tree) find the run already here, so nothing fires twice. The
 *    api backs this up: a repeated requestId is a 409, never a second charge.
 *  - Leaving the processing screen (History, brand, browser back) no longer
 *    yanks the user to the result when it lands; GenerationNotifier offers a
 *    toast instead, unless a processing screen is watching that run.
 *  - A reload loses the module state, but the id is in the URL
 *    (/generating/:id) and in sessionStorage. resumeGeneration() then polls
 *    GET /api/transform/status/:id until the server's outcome is known.
 *  - A lost response (network error, client timeout) also falls back to
 *    polling: the server may well have finished and charged for it.
 *
 * Flow: queueGeneration() (catalog's Generate) → /generating/:id →
 * ProcessingScreen calls launchGeneration(id) once the session is ready
 * (LESSONS_LEARNED #20) → done / failed. ProcessingScreen still owns the
 * moment of firing and the retry UX (LESSONS_LEARNED #14).
 *
 * The photo itself is never persisted: after a reload the result is shown
 * without the "before" image, and a failed resumed run cannot be retried.
 */

'use client';

import { useCallback, useSyncExternalStore } from 'react';

import {
  ERROR_CODES,
  LIMITS,
  type ErrorCode,
  type Generation,
  type GenerationMode,
  type TransformResult,
} from '@styleme/shared';

import { api, ApiClientError, CLIENT_ERROR_CODES } from '@/lib/api-client';
import { getQueryClient } from '@/lib/query-provider';

export type GenerationParams =
  | { mode: 'preset'; styleId: number; customPrompt: null }
  | { mode: 'custom'; styleId: null; customPrompt: string }
  | { mode: 'reference'; styleId: null; customPrompt: null };

export interface GenerationInputs {
  photo: Blob;
  /** The store's preview URL at start; shown only while it is still the current photo. */
  photoUrl: string;
  reference: Blob | null;
}

/**
 * queued: waiting for ProcessingScreen to fire it. pending: sent, or being
 * polled. lost: the server has no record of it (never arrived, or expired).
 */
export type RunStatus = 'queued' | 'pending' | 'done' | 'failed' | 'lost';

export interface GenerationRun {
  readonly id: string;
  /** Null after a reload when sessionStorage had no record (another tab). */
  readonly params: GenerationParams | null;
  /** Null after a reload: retry needs the photo, which is gone. */
  readonly inputs: GenerationInputs | null;
  readonly status: RunStatus;
  /** True when the outcome is being (or was) read by polling. */
  readonly resumed: boolean;
  readonly resultUrl: string | null;
  readonly error: unknown;
  /** When the run reached a final state; anchors "resets in" messages. */
  readonly settledAt: number | null;
}

// ============================================================================
// Store
// ============================================================================

const runs = new Map<string, GenerationRun>();
const listeners = new Set<() => void>();
const settledListeners = new Set<(run: GenerationRun) => void>();
const watchers = new Map<string, number>();

function update(id: string, patch: Partial<GenerationRun>): GenerationRun {
  const prev = runs.get(id);
  if (!prev) throw new Error(`Unknown generation run ${id}`);
  const settling = patch.status !== undefined && patch.status !== prev.status && isSettled(patch.status);
  const next: GenerationRun = { ...prev, ...patch, ...(settling ? { settledAt: Date.now() } : {}) };
  runs.set(id, next);
  if (settling) {
    forgetPending(id);
    for (const fn of settledListeners) fn(next);
  }
  for (const fn of listeners) fn();
  return next;
}

const isSettled = (s: RunStatus): boolean => s === 'done' || s === 'failed' || s === 'lost';

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getGenerationRun(id: string): GenerationRun | undefined {
  return runs.get(id);
}

export function useGenerationRun(id: string): GenerationRun | undefined {
  const get = useCallback(() => runs.get(id), [id]);
  return useSyncExternalStore(subscribe, get, () => undefined);
}

/** Called once per run that reaches done, failed or lost. */
export function onGenerationSettled(fn: (run: GenerationRun) => void): () => void {
  settledListeners.add(fn);
  return () => settledListeners.delete(fn);
}

/** A processing screen showing `id`: while watched, no toast is needed. */
export function watchGeneration(id: string): () => void {
  watchers.set(id, (watchers.get(id) ?? 0) + 1);
  return () => {
    const n = (watchers.get(id) ?? 1) - 1;
    if (n > 0) watchers.set(id, n);
    else watchers.delete(id);
  };
}

export function isGenerationWatched(id: string): boolean {
  return (watchers.get(id) ?? 0) > 0;
}

// ============================================================================
// sessionStorage: what a reload needs to pick runs up again
// ============================================================================

const PENDING_KEY = 'styleme.pendingGenerations';

interface PendingRecord {
  id: string;
  params: GenerationParams;
  startedAt: number;
}

function readPending(): PendingRecord[] {
  try {
    const raw = window.sessionStorage.getItem(PENDING_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as PendingRecord[]).filter((r) => typeof r?.id === 'string') : [];
  } catch {
    // Storage disabled or corrupt: resuming then relies on the URL alone.
    return [];
  }
}

function writePending(records: PendingRecord[]): void {
  try {
    if (records.length === 0) window.sessionStorage.removeItem(PENDING_KEY);
    else window.sessionStorage.setItem(PENDING_KEY, JSON.stringify(records));
  } catch {
    // Best effort, as above.
  }
}

function rememberPending(record: PendingRecord): void {
  writePending([...readPending().filter((r) => r.id !== record.id), record]);
}

function forgetPending(id: string): void {
  const records = readPending();
  if (records.some((r) => r.id === id)) writePending(records.filter((r) => r.id !== id));
}

/** Runs a previous page load started and never saw finish. */
export function pendingGenerationIds(): string[] {
  return readPending().map((r) => r.id);
}

// ============================================================================
// Starting, launching, resuming
// ============================================================================

/** Register a run for the processing screen to fire. Returns its id. */
export function queueGeneration(params: GenerationParams, inputs: GenerationInputs): string {
  const id = crypto.randomUUID();
  runs.set(id, {
    id,
    params,
    inputs,
    status: 'queued',
    resumed: false,
    resultUrl: null,
    error: null,
    settledAt: null,
  });
  for (const fn of listeners) fn();
  return id;
}

/** Queue a fresh run with a failed run's inputs. Null when it has none. */
export function requeueGeneration(id: string): string | null {
  const run = runs.get(id);
  if (!run?.params || !run.inputs) return null;
  return queueGeneration(run.params, run.inputs);
}

function send(id: string, params: GenerationParams, inputs: GenerationInputs): Promise<TransformResult> {
  switch (params.mode) {
    case 'preset':
      return api.transformByStyleId(inputs.photo, params.styleId, id);
    case 'custom':
      return api.transformCustom(inputs.photo, params.customPrompt, id);
    case 'reference':
      if (!inputs.reference) return Promise.reject(new Error('Missing reference image'));
      return api.transformWithReference(inputs.photo, inputs.reference, id);
  }
}

/** The response may have been lost after the server took the request. */
function outcomeUnknown(err: unknown): boolean {
  return (
    err instanceof ApiClientError &&
    (err.status === 0 || err.code === ERROR_CODES.DUPLICATE_REQUEST)
  );
}

/** Fire a queued run. Idempotent: anything but 'queued' is left alone. */
export function launchGeneration(id: string): void {
  const run = runs.get(id);
  if (!run || run.status !== 'queued' || !run.params || !run.inputs) return;
  const startedAt = Date.now();
  update(id, { status: 'pending' });
  rememberPending({ id, params: run.params, startedAt });

  send(id, run.params, run.inputs).then(
    (data) => {
      const qc = getQueryClient();
      qc.setQueryData(['balance'], data.balance);
      void qc.invalidateQueries({ queryKey: ['generations', 'infinite'] });
      update(id, { status: 'done', resultUrl: data.resultImage });
    },
    (err: unknown) => {
      // A quota error carries the current balance: keep the header honest.
      if (err instanceof ApiClientError && err.code === ERROR_CODES.QUOTA_EXCEEDED && err.details?.balance) {
        getQueryClient().setQueryData(['balance'], err.details.balance);
      }
      if (outcomeUnknown(err)) {
        update(id, { resumed: true });
        void poll(id, startedAt, err);
        return;
      }
      update(id, { status: 'failed', error: err });
    },
  );
}

/**
 * Pick up a run this page load did not start (after a reload): poll the
 * server for its outcome. No-op if the run is already known.
 */
export function resumeGeneration(id: string): void {
  if (runs.has(id)) return;
  const record = readPending().find((r) => r.id === id);
  runs.set(id, {
    id,
    params: record?.params ?? null,
    inputs: null,
    status: 'pending',
    resumed: true,
    resultUrl: null,
    error: null,
    settledAt: null,
  });
  for (const fn of listeners) fn();
  void poll(id, record?.startedAt ?? Date.now(), null);
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const paramsOf = (g: Generation): GenerationParams => {
  const mode: GenerationMode = g.mode;
  if (mode === 'preset' && g.styleId !== null) return { mode, styleId: g.styleId, customPrompt: null };
  if (mode === 'custom' && g.customPrompt) return { mode, styleId: null, customPrompt: g.customPrompt };
  return { mode: 'reference', styleId: null, customPrompt: null };
};

/**
 * Ask until the server knows. `cause` is the send error that made the
 * outcome unknown; if the server never saw the request, that is the error to
 * show (a network error says "check your connection", not "lost").
 */
async function poll(id: string, startedAt: number, cause: unknown): Promise<void> {
  const deadline = startedAt + LIMITS.TRANSFORM_CLIENT_TIMEOUT_MS;
  for (;;) {
    try {
      const status = await api.getTransformStatus(id);
      if (status.state === 'done') {
        const qc = getQueryClient();
        qc.setQueryData(['generation', id], status.generation);
        void qc.invalidateQueries({ queryKey: ['balance'] });
        void qc.invalidateQueries({ queryKey: ['generations', 'infinite'] });
        update(id, {
          status: 'done',
          resultUrl: status.generation.resultUrl,
          params: runs.get(id)?.params ?? paramsOf(status.generation),
        });
        return;
      }
      if (status.state === 'failed') {
        void getQueryClient().invalidateQueries({ queryKey: ['balance'] });
        update(id, { status: 'failed', error: serverError(status.code) });
        return;
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.code === ERROR_CODES.NOT_FOUND) {
        if (cause !== null && !(cause instanceof ApiClientError && cause.code === ERROR_CODES.DUPLICATE_REQUEST)) {
          update(id, { status: 'failed', error: cause });
        } else {
          update(id, { status: 'lost' });
        }
        return;
      }
      if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
        update(id, { status: 'failed', error: err });
        return;
      }
      // Still unreachable after a send that never got through: say so now
      // rather than spin until the deadline.
      if (isNetworkError(err) && isNetworkError(cause)) {
        update(id, { status: 'failed', error: cause });
        return;
      }
      // Anything else (offline, 5xx, rate limit): keep asking until the deadline.
    }
    if (Date.now() > deadline) {
      update(id, {
        status: 'failed',
        error: new ApiClientError({
          code: ERROR_CODES.UPSTREAM_FAILED,
          message: 'Still pending at the client deadline',
          status: 0,
        }),
      });
      return;
    }
    await sleep(LIMITS.TRANSFORM_STATUS_POLL_MS);
  }
}

const isNetworkError = (err: unknown): boolean =>
  err instanceof ApiClientError && err.code === CLIENT_ERROR_CODES.NETWORK_ERROR;

function serverError(code: ErrorCode): ApiClientError {
  return new ApiClientError({ code, message: `Transform failed: ${code}`, status: 0 });
}

/** For "no session" on the processing screen (not a run state). */
export const AUTH_FAILED_ERROR = new ApiClientError({
  code: CLIENT_ERROR_CODES.AUTH_FAILED,
  message: 'No session',
  status: 0,
});

/**
 * Generations table access (Supabase Postgres).
 *
 * Each successful transform is recorded for: user history, billing
 * reconciliation, and analytics. Writes use the service-role client
 * because the request handler already authenticated the user via JWT
 * and we don't want to round-trip through the user's anon session.
 *
 * RLS policy (defined in supabase/migrations) restricts SELECT to
 * `auth.uid() = user_id`, so users can only read their own rows.
 *
 * Day 5 (ADR-008): list + softDelete added; insert now carries `mode`
 * and `customPrompt` for deterministic regenerate flow.
 * Day 8 (ADR-011): cursor codec extracted to lib/cursor.ts for testing.
 * ADR-010 seam 1: every row carries its catalog `domain`.
 * M1-07: rows record `result_path` (private Storage); the list answers with
 * signed URLs, or null for images that are gone (lib/result-storage.ts).
 * The caller now supplies the id, because the Storage object is named
 * after it before the row exists.
 * M1-09: delete = remove the Storage object, then scrub_generations() the
 * row (content erased, billing stub kept, see the migration). Used for a
 * single row, for "delete all my data", and by the retention sweep.
 * M2-06: getGeneration, one row by id.
 */

import type { CatalogDomain, Generation, GenerationMode } from '@styleme/shared';

import { decodeCursor, encodeCursor } from '../lib/cursor';
import { removeResultObjects, resolveResultUrls } from '../lib/result-storage';
import { supabaseAdmin } from '../lib/supabase';
import { logger } from '../logger';

// ============================================================================
// Insert
// ============================================================================

export interface InsertGenerationInput {
  id: string;
  userId: string;
  domain: CatalogDomain;
  mode: GenerationMode;
  styleId: number | null;
  styleName: string;
  /** Required iff mode === 'custom'; ignored otherwise. */
  customPrompt: string | null;
  /** Upstream (Replicate) URL — kept for debugging; it expires in ~1 h. */
  resultUrl: string;
  /** Storage object path, or null if the result could not be stored. */
  resultPath: string | null;
  costCents: number;
}

/**
 * Best effort: a failed insert is logged, never thrown. We still surface the
 * result to the user — losing a history row is not worth failing the whole
 * transform on.
 */
export async function insertGeneration(input: InsertGenerationInput): Promise<void> {
  const { id } = input;

  if (!supabaseAdmin) {
    logger.warn({ id }, '[generations] Supabase not configured — skipping persistence');
    return;
  }

  const { error } = await supabaseAdmin.from('generations').insert({
    id,
    user_id: input.userId,
    domain: input.domain,
    mode: input.mode,
    style_id: input.styleId,
    style_name: input.styleName,
    custom_prompt: input.mode === 'custom' ? input.customPrompt : null,
    result_url: input.resultUrl,
    result_path: input.resultPath,
    cost_cents: input.costCents,
  });

  if (error) {
    logger.error({ err: error, id }, '[generations] insert failed (non-fatal)');
  }
}

// ============================================================================
// List (cursor paginated) — codec lives in lib/cursor.ts (Day 8)
// ============================================================================

interface GenerationRow {
  id: string;
  user_id: string;
  domain: CatalogDomain;
  mode: GenerationMode;
  style_id: number | null;
  style_name: string;
  custom_prompt: string | null;
  result_url: string | null;
  result_path: string | null;
  cost_cents: number;
  created_at: string;
  deleted_at: string | null;
}

function rowToGeneration(row: GenerationRow, resultUrl: string | null): Generation {
  return {
    id: row.id,
    userId: row.user_id,
    domain: row.domain,
    mode: row.mode,
    styleId: row.style_id,
    styleName: row.style_name,
    customPrompt: row.custom_prompt,
    resultUrl,
    costCents: row.cost_cents,
    createdAt: row.created_at,
    deletedAt: row.deleted_at,
  };
}

export interface ListGenerationsInput {
  userId: string;
  cursor?: string;
  limit: number;
}

export interface ListGenerationsResult {
  items: Generation[];
  nextCursor: string | null;
}

export async function listGenerations(
  input: ListGenerationsInput,
): Promise<ListGenerationsResult> {
  if (!supabaseAdmin) {
    logger.warn('[generations] Supabase not configured — returning empty page');
    return { items: [], nextCursor: null };
  }

  // Fetch one extra to detect whether there's a next page.
  const fetchSize = input.limit + 1;

  let query = supabaseAdmin
    .from('generations')
    .select('*')
    .eq('user_id', input.userId)
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(fetchSize);

  if (input.cursor) {
    const decoded = decodeCursor(input.cursor);
    if (decoded) {
      // Keyset pagination — stable even under equal-timestamp rows.
      // `.or()` string here is intentional: PostgREST does not expose
      // tuple comparison, so we express `(t < X) OR (t = X AND id < Y)`.
      query = query.or(
        `created_at.lt.${decoded.createdAt},and(created_at.eq.${decoded.createdAt},id.lt.${decoded.id})`,
      );
    }
    // Malformed cursor → ignore & return first page. Non-fatal.
  }

  const { data, error } = await query;

  if (error) {
    // Logged (and reported) once, by the error handler.
    throw new Error('Failed to load generations', { cause: error });
  }

  const rows = (data ?? []) as GenerationRow[];
  const hasMore = rows.length > input.limit;
  const page = rows.slice(0, input.limit);
  const resultUrls = await resolveResultUrls(page);
  const items = page.map((row, i) => rowToGeneration(row, resultUrls[i] ?? null));
  const last = items[items.length - 1];
  const nextCursor = hasMore && last ? encodeCursor(last.createdAt, last.id) : null;

  return { items, nextCursor };
}

// ============================================================================
// One row (M2-06)
// ============================================================================

/**
 * One of the user's visible generations, with a fresh signed URL; null when
 * there is no such row (nonexistent, deleted, or someone else's) or no
 * database. For deep links (/result/:id, /history/:id) and resumed transforms.
 */
export async function getGeneration(userId: string, id: string): Promise<Generation | null> {
  if (!supabaseAdmin) return null;

  const { data, error } = await supabaseAdmin
    .from('generations')
    .select('*')
    .eq('user_id', userId)
    .eq('id', id)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) throw new Error('Failed to load generation', { cause: error });
  if (!data) return null;

  const row = data as GenerationRow;
  const [resultUrl] = await resolveResultUrls([row]);
  return rowToGeneration(row, resultUrl ?? null);
}

// ============================================================================
// Delete (M1-09)
// ============================================================================

/** Rows handled per Storage remove + scrub round trip. */
export const DELETE_BATCH_SIZE = 100;

interface ContentRow {
  id: string;
  result_path: string | null;
}

/** Remove the batch's objects, then erase the rows. Returns rows scrubbed. */
async function eraseRows(rows: readonly ContentRow[]): Promise<number> {
  if (!supabaseAdmin || rows.length === 0) return 0;
  // Objects first: if Storage fails, the paths stay on the rows and a retry
  // (or the next retention sweep) can still find them.
  await removeResultObjects(rows.flatMap((r) => (r.result_path ? [r.result_path] : [])));
  const { data, error } = await supabaseAdmin.rpc('scrub_generations', {
    p_ids: rows.map((r) => r.id),
  });
  if (error) throw new Error('Failed to scrub generations', { cause: error });
  return typeof data === 'number' ? data : rows.length;
}

/**
 * Delete one of the user's generations. Returns `false` when there is no
 * such visible row (nonexistent, already deleted, or someone else's) —
 * indistinguishable to the caller, so the route answers 404 for all three.
 *
 * `.eq('user_id', userId)` even though RLS would enforce it — belt and
 * suspenders; the service role bypasses RLS.
 */
export async function deleteGeneration(userId: string, id: string): Promise<boolean> {
  if (!supabaseAdmin) {
    logger.warn('[generations] Supabase not configured — nothing to delete');
    return false;
  }

  const { data, error } = await supabaseAdmin
    .from('generations')
    .select('id, result_path')
    .eq('user_id', userId)
    .eq('id', id)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) throw new Error('Failed to look up generation', { cause: error });
  if (!data) return false;

  await eraseRows([data as ContentRow]);
  return true;
}

/**
 * "Delete all my data": erase every row of the user's that still holds
 * content, including rows soft-deleted before M1-09. Returns rows erased.
 */
export async function deleteAllGenerations(userId: string): Promise<number> {
  if (!supabaseAdmin) return 0;

  let total = 0;
  for (;;) {
    const { data, error } = await supabaseAdmin
      .from('generations')
      .select('id, result_path')
      .eq('user_id', userId)
      .not('result_url', 'is', null)
      .limit(DELETE_BATCH_SIZE);
    if (error) throw new Error('Failed to list generations for deletion', { cause: error });
    const rows = (data ?? []) as ContentRow[];
    if (rows.length === 0) return total;
    total += await eraseRows(rows);
    if (rows.length < DELETE_BATCH_SIZE) return total;
  }
}

/**
 * Retention: erase up to `limit` rows created before `cutoff` that still
 * hold content, oldest first. Returns rows erased (0 = nothing left).
 */
export async function eraseGenerationsCreatedBefore(cutoff: Date, limit: number): Promise<number> {
  if (!supabaseAdmin) return 0;

  const { data, error } = await supabaseAdmin
    .from('generations')
    .select('id, result_path')
    .not('result_url', 'is', null)
    .lt('created_at', cutoff.toISOString())
    .order('created_at', { ascending: true })
    .limit(limit);
  if (error) throw new Error('Failed to list expired generations', { cause: error });
  return eraseRows((data ?? []) as ContentRow[]);
}

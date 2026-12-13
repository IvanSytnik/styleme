/**
 * Generations routes.
 *
 *   GET    /api/generations          — cursor-paginated feed
 *   GET    /api/generations/:id      — one result (M2-06: deep links)
 *   DELETE /api/generations          — erase all of the caller's results (M1-09)
 *   DELETE /api/generations/:id      — erase one result (M1-09)
 *
 * Deleting removes the image from Storage at once and erases the row's
 * content; a content-free billing stub remains (see db/generations.ts).
 *
 * Auth-required. Users only see their own rows (enforced at both the
 * DB query level and via RLS).
 */

import { Router, type Request, type Response, type NextFunction } from 'express';

import {
  ERROR_CODES,
  idParamSchema,
  listGenerationsQuerySchema,
  type ApiResponse,
  type DeleteAllGenerationsResult,
  type Generation,
  type GenerationListPage,
} from '@styleme/shared';

import { deleteUserEvents } from '../db/events';
import { deleteAllGenerations, deleteGeneration, getGeneration, listGenerations } from '../db/generations';
import { HttpError } from '../middleware/error-handler';
import { requireAuth } from '../middleware/auth';
import { validate } from '../middleware/validate';

export const generationsRouter = Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ============================================================================
// GET /api/generations
// ============================================================================

generationsRouter.get(
  '/api/generations',
  requireAuth,
  async (
    req: Request,
    res: Response<ApiResponse<GenerationListPage>>,
    next: NextFunction,
  ) => {
    try {
      const parsed = listGenerationsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new HttpError(
          400,
          ERROR_CODES.VALIDATION_FAILED,
          parsed.error.issues[0]?.message ?? 'Invalid query',
        );
      }

      const { items, nextCursor } = await listGenerations({
        userId: req.user!.id,
        cursor: parsed.data.cursor,
        limit: parsed.data.limit,
      });

      res.json({ success: true, data: { items, nextCursor } });
    } catch (err) {
      next(err);
    }
  },
);

// ============================================================================
// GET /api/generations/:id (M2-06)
// ============================================================================

generationsRouter.get(
  '/api/generations/:id',
  requireAuth,
  validate(idParamSchema, 'params'),
  async (req: Request, res: Response<ApiResponse<Generation>>, next: NextFunction) => {
    try {
      const generation = await getGeneration(req.user!.id, (req.params as { id: string }).id);
      // Nonexistent, deleted or someone else's: indistinguishable, all 404.
      if (!generation) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Generation not found');
      res.json({ success: true, data: generation });
    } catch (err) {
      next(err);
    }
  },
);

// ============================================================================
// DELETE /api/generations — "delete all my data" (results, prompts, events)
// ============================================================================

generationsRouter.delete(
  '/api/generations',
  requireAuth,
  async (req: Request, res: Response<ApiResponse<DeleteAllGenerationsResult>>, next: NextFunction) => {
    try {
      const deleted = await deleteAllGenerations(req.user!.id);
      // M1-11: the user's product events go too (ADR-019).
      await deleteUserEvents(req.user!.id);
      res.json({ success: true, data: { deleted } });
    } catch (err) {
      next(err);
    }
  },
);

// ============================================================================
// DELETE /api/generations/:id
// ============================================================================

generationsRouter.delete(
  '/api/generations/:id',
  requireAuth,
  async (req: Request, res: Response<ApiResponse<{ deleted: true }>>, next: NextFunction) => {
    try {
      const id = req.params.id;
      if (!id || !UUID_RE.test(id)) {
        throw new HttpError(
          400,
          ERROR_CODES.VALIDATION_FAILED,
          'Invalid generation id',
        );
      }

      const ok = await deleteGeneration(req.user!.id, id);
      if (!ok) {
        // Either the row doesn't exist, was already deleted, or belongs to
        // another user. All three are indistinguishable to a caller — 404.
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Generation not found');
      }

      res.json({ success: true, data: { deleted: true } });
    } catch (err) {
      next(err);
    }
  },
);

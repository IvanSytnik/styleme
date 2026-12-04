/**
 * POST /api/events — client-side product events (M1-11, ADR-019).
 *
 * Only `clientEventSchema` shapes are accepted (visit, upload, download,
 * share); generation and quota events are recorded by the api itself.
 * Answers 202 before the insert finishes: analytics never makes the UI
 * wait, and a dropped event is not the client's problem.
 */
import { Router, type NextFunction, type Request, type Response } from 'express';

import { clientEventSchema, ERROR_CODES, type ApiResponse } from '@styleme/shared';

import { recordEvent, type EventProps } from '../db/events';
import { requireAuth } from '../middleware/auth';
import { HttpError } from '../middleware/error-handler';

export const eventsRouter = Router();

eventsRouter.post(
  '/api/events',
  requireAuth,
  (req: Request, res: Response<ApiResponse<{ accepted: true }>>, next: NextFunction) => {
    try {
      const parsed = clientEventSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'Invalid event');
      }
      const { name, ref, locale, ...props } = parsed.data;
      void recordEvent({ name, userId: req.user!.id, ref, locale, props: props as EventProps });
      res.status(202).json({ success: true, data: { accepted: true } });
    } catch (err) {
      next(err);
    }
  },
);

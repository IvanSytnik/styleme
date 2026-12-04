/**
 * Zod schemas for API request validation.
 *
 * Both web (form validation) and api (request body validation) import from here.
 * Drift between client and server validation is now impossible by construction.
 */

import { z } from 'zod';

import { LIMITS } from '../constants/limits';

export const transformByStyleIdSchema = z.object({
  styleId: z.coerce.number().int().min(1).max(40),
});

export const transformCustomSchema = z.object({
  hairstyle: z
    .string()
    .trim()
    .min(
      LIMITS.MIN_CUSTOM_PROMPT_LENGTH,
      `Hairstyle description must be at least ${LIMITS.MIN_CUSTOM_PROMPT_LENGTH} characters`,
    )
    .max(
      LIMITS.MAX_CUSTOM_PROMPT_LENGTH,
      `Hairstyle description must be ${LIMITS.MAX_CUSTOM_PROMPT_LENGTH} characters or less`,
    ),
});

/**
 * Day 6 (ADR-009): grant-reward is claimed with a server-issued nonce,
 * not an ad-network token. The nonce was issued by POST /api/billing/ad-session
 * and is bound to the requesting user + a minimum-watch timer.
 */
export const grantRewardSchema = z.object({
  nonce: z.string().uuid('Invalid ad session'),
});

export const listGenerationsQuerySchema = z.object({
  cursor: z.string().max(256).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

/**
 * Product events (M1-11, ADR-019). The client may only send these four,
 * each with a fixed shape; generate_* and quota_hit are recorded by the api
 * itself, so the funnel's numbers can't be inflated from a browser.
 */
export const CLIENT_EVENT_NAMES = ['visit', 'upload', 'download', 'share'] as const;
export const SERVER_EVENT_NAMES = ['generate_start', 'generate_ok', 'generate_fail', 'quota_hit'] as const;
export type EventName = (typeof CLIENT_EVENT_NAMES)[number] | (typeof SERVER_EVENT_NAMES)[number];

const eventBase = z.object({
  /** Acquisition source from `?ref=` (e.g. tiktok, friends). */
  ref: z
    .string()
    .regex(/^[a-z0-9_-]{1,32}$/i)
    .transform((v) => v.toLowerCase())
    .optional(),
  locale: z.enum(['en', 'de', 'uk', 'ru']).optional(),
});

const RESULT_SURFACES = ['result', 'history'] as const;

export const clientEventSchema = z.discriminatedUnion('name', [
  eventBase.extend({ name: z.literal('visit') }).strict(),
  eventBase.extend({ name: z.literal('upload'), source: z.enum(['file', 'drop', 'camera', 'native_camera']) }).strict(),
  eventBase.extend({ name: z.literal('download'), from: z.enum(RESULT_SURFACES) }).strict(),
  eventBase.extend({ name: z.literal('share'), from: z.enum(RESULT_SURFACES) }).strict(),
]);

export type TransformByStyleIdInput = z.infer<typeof transformByStyleIdSchema>;
export type TransformCustomInput = z.infer<typeof transformCustomSchema>;
export type GrantRewardInput = z.infer<typeof grantRewardSchema>;
export type ListGenerationsQuery = z.infer<typeof listGenerationsQuerySchema>;
export type ClientEventInput = z.input<typeof clientEventSchema>;

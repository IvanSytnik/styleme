/**
 * Validates the `:id` segment of /generating, /result and /history pages
 * (M2-06) with the api's own schema. Used by Server Components only: kept
 * out of routes.ts, which the client header imports, so zod stays out of
 * the shared client bundle (M2-09, PERF-01).
 */
import { idParamSchema } from '@styleme/shared';

export const isValidId = (id: string): boolean => idParamSchema.safeParse({ id }).success;

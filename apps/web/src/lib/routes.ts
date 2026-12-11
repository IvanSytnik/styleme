/**
 * Screen paths (M2-06, FEAT-08), without the locale prefix: pass them to the
 * router from i18n/navigation.ts.
 *
 *   /                 upload
 *   /style            catalog (needs a photo in memory, else back to /)
 *   /generating/:id   processing; resumes after a reload (id = request id)
 *   /result/:id       result; after a reload, read from the server
 *   /history          history list
 *   /history/:id      one past result
 */
import { idParamSchema } from '@styleme/shared';

export const ROUTES = {
  upload: '/',
  style: '/style',
  generating: (id: string) => `/generating/${id}`,
  result: (id: string) => `/result/${id}`,
  history: '/history',
  historyDetail: (id: string) => `/history/${id}`,
} as const;

export const isValidId = (id: string): boolean => idParamSchema.safeParse({ id }).success;

/** Private screens: never indexed. */
export const PRIVATE_PAGE_ROBOTS = { index: false, follow: false } as const;

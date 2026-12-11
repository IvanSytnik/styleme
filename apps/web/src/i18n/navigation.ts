/**
 * Locale-aware navigation (M2-06). `Link`, `useRouter` and `usePathname`
 * take and return paths WITHOUT the locale prefix ('/history', not
 * '/de/history') and keep the current locale. Use these, not next/link or
 * next/navigation, for links between screens.
 */
import { createNavigation } from 'next-intl/navigation';

import { routing } from './routing';

export const { Link, useRouter, usePathname, redirect } = createNavigation(routing);

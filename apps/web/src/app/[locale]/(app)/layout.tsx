import type { ReactNode } from 'react';

import { GenerationNotifier } from '@/features/processing/components/generation-notifier';

import { AppHeader } from '../../_components/app-header';
import styles from '../../page.module.css';

/**
 * Shell of every app screen (M2-06, FEAT-08). Each screen is its own route
 * (see lib/routes.ts) instead of a Zustand `screen` switch on one page, so
 * reload, Back and links work. Header and notifier stay mounted across
 * screen changes; a locale switch remounts the whole [locale] tree.
 */
export default function AppLayout({ children }: { children: ReactNode }): React.ReactElement {
  return (
    <>
      <AppHeader />
      <GenerationNotifier />
      <main className={styles.main}>{children}</main>
    </>
  );
}

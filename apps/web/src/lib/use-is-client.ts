import { useSyncExternalStore } from 'react';

const NOOP_UNSUBSCRIBE = (): void => {};
const subscribeNever = (): (() => void) => NOOP_UNSUBSCRIBE;
const getClientSnapshot = (): boolean => true;
const getServerSnapshot = (): boolean => false;

/**
 * SSR mount guard for portals and client-only markup (Lesson 13).
 *
 * `false` on the server and during hydration, `true` on the client. A store
 * with a no-op subscribe rather than `useEffect(() => setMounted(true), [])`,
 * which costs an extra render and is flagged by
 * `react-hooks/set-state-in-effect`.
 */
export function useIsClient(): boolean {
  return useSyncExternalStore(subscribeNever, getClientSnapshot, getServerSnapshot);
}

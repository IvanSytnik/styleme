/**
 * Keyboard model for radio groups and tab lists (M1-14 follow-up, UX-11),
 * per the WAI-ARIA Authoring Practices:
 *  - the group is one Tab stop: only the checked/selected item (or the
 *    first, when none is) has tabIndex 0 — see `rovingTabIndex`;
 *  - Arrow keys move to the previous/next item and select it, wrapping;
 *    Home/End jump to the first/last.
 *
 * Items are found in the DOM (role="radio" / role="tab" children of the
 * group), so callers need no refs: put `onKeyDown={rovingKeyDown(...)}` on
 * each item.
 */
import type { KeyboardEvent } from 'react';

const STEP: Record<string, 1 | -1> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** tabIndex for item `index` when `selectedIndex` is checked (-1 = none). */
export const rovingTabIndex = (index: number, selectedIndex: number): 0 | -1 =>
  index === (selectedIndex < 0 ? 0 : selectedIndex) ? 0 : -1;

export function rovingKeyDown(
  index: number,
  count: number,
  select: (index: number) => void,
): (e: KeyboardEvent<HTMLElement>) => void {
  return (e) => {
    let next: number;
    if (e.key in STEP) next = (index + STEP[e.key]! + count) % count;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = count - 1;
    else return;
    e.preventDefault();
    select(next);
    const group = e.currentTarget.parentElement;
    const items = group?.querySelectorAll<HTMLElement>(':scope > [role="radio"], :scope > [role="tab"]');
    items?.[next]?.focus();
  };
}

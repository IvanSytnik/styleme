/**
 * UX-11: radio groups and tabs follow the ARIA keyboard model (one Tab
 * stop, arrows move and select, Home/End), and the processing screen stops
 * its looping animations under prefers-reduced-motion.
 */
import { expect, test, type Locator } from '@playwright/test';

import { uploadFixturePhoto } from './helpers';

const tabStops = (items: Locator): Promise<number> =>
  items.evaluateAll((els) => els.filter((el) => el.getAttribute('tabindex') === '0').length);

test('mode selector and preset grid are arrow-key radio groups', async ({ page }) => {
  await page.goto('/');
  await uploadFixturePhoto(page);

  const modes = page.getByRole('radiogroup', { name: 'How would you like to choose a hairstyle?' }).getByRole('radio');
  expect(await tabStops(modes)).toBe(1);
  await modes.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(modes.nth(1)).toBeFocused();
  await expect(modes.nth(1)).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(modes.first()).toHaveAttribute('aria-checked', 'true');

  const presets = page.getByRole('radiogroup', { name: 'Hairstyle', exact: true }).getByRole('radio');
  expect(await tabStops(presets)).toBe(1);
  await presets.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(presets.nth(1)).toBeFocused();
  await expect(presets.nth(1)).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('End');
  await expect(presets.last()).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(presets.first()).toHaveAttribute('aria-checked', 'true');

  const tabs = page.getByRole('tab');
  await tabs.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(1)).toBeFocused();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
});

test('processing animations stop under prefers-reduced-motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/transform**', () => {}); // keep the screen on processing
  await page.goto('/');
  await uploadFixturePhoto(page);
  await page.getByRole('radio', { name: 'Classic Bob' }).first().click();
  await page.getByRole('button', { name: 'Generate ✨' }).click();

  const shimmer = page.locator('[class*="shimmer"]');
  await expect(shimmer).toBeAttached();
  expect(await shimmer.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
});

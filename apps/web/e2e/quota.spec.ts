/**
 * Quota gate: 3 free generations succeed, the 4th surfaces QUOTA_EXCEEDED.
 *
 * Isolation: each Playwright context starts with empty storage → Supabase
 * anonymous sign-in mints a FRESH user → quota counters start clean even
 * against persistent Redis. (Locally the api also runs in-memory.)
 */
import { expect, test } from '@playwright/test';

import { expectResult, generateFirstPreset, uploadFixturePhoto } from './helpers';

test('fourth generation is blocked with QUOTA_EXCEEDED', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await uploadFixturePhoto(page);

  for (let i = 0; i < 3; i += 1) {
    await generateFirstPreset(page);
    await expectResult(page);
    await page.getByRole('button', { name: 'Try another style' }).click();
    await expect(page.getByRole('button', { name: 'Generate ✨' })).toBeVisible();
  }

  // Free pool exhausted → header shows 0/3.
  await expect(page.getByText('0/3')).toBeVisible();

  await generateFirstPreset(page);
  // Error surfaces as a sonner toast built from errors.QUOTA_EXCEEDED.
  await expect(page.getByText('No credits left')).toBeVisible({ timeout: 30_000 });
});

/**
 * M1-05 (ADR-020) / M2-00 (ADR-021): the per-network and the global daily
 * caps. Simulated with a routed 429: reaching a real cap would take
 * TRANSFORM_PER_IP_PER_DAY or TRANSFORM_GLOBAL_PER_DAY generations.
 */
const DAILY_CAPS = [
  ['DAILY_LIMIT_REACHED', 'Daily limit reached', 'You can generate again in 2 hours.'],
  // M2-00 (ADR-021): the global budget breaker.
  ['CAPACITY_REACHED', "Today's free capacity is used up", 'Generation opens again in 2 hours.'],
] as const;

for (const [code, title, reset] of DAILY_CAPS) {
  test(`${code} shows its own message and reset time, without retry`, async ({ page }) => {
    await page.route('**/api/transform', (route) =>
      route.fulfill({
        status: 429,
        contentType: 'application/json',
        headers: { 'retry-after': '7200' },
        body: JSON.stringify({
          success: false,
          error: { code, message: 'limit', details: { retryAfterSeconds: 7200 } },
        }),
      }),
    );
    await page.goto('/');
    await uploadFixturePhoto(page);
    await generateFirstPreset(page);

    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page.getByText(reset)).toBeVisible();
    await expect(page.getByRole('button', { name: /try again/i })).toHaveCount(0);
  });
}

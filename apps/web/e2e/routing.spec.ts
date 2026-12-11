/**
 * M2-06 (FEAT-08, UX-04): screens are URLs, and a generation survives a reload.
 *
 * E2E has no service-role key, so no generation rows exist: a resumed run's
 * "done" is simulated by answering GET /api/transform/status/:id in the page.
 */
import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { expectResult, generateFirstPreset, uploadFixturePhoto } from './helpers';

const UUID = '[0-9a-f-]{36}';

/** Answer the status poll for `id` with a finished generation. */
async function fakeDone(page: Page, id: string): Promise<void> {
  const image =
    'data:image/svg+xml,' +
    encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>');
  await page.route(`**/api/transform/status/${id}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': new URL(page.url() || 'http://localhost:3000').origin },
      body: JSON.stringify({
        success: true,
        data: {
          state: 'done',
          generation: {
            id,
            userId: 'e2e',
            domain: 'hairstyle',
            mode: 'preset',
            styleId: 1,
            styleName: 'Classic Bob',
            customPrompt: null,
            resultUrl: image,
            costCents: 0,
            createdAt: new Date().toISOString(),
            deletedAt: null,
          },
        },
      }),
    }),
  );
}

test('Back works between screens; /style without a photo goes to /', async ({ page }) => {
  await page.goto('/');
  await uploadFixturePhoto(page);
  await expect(page).toHaveURL(/\/style$/);

  await page.goBack();
  await expect(page.locator('[data-testid="photo-file-input"]')).toBeAttached();

  await page.goForward();
  await expect(page).toHaveURL(/\/style$/);
  await page.reload(); // the photo lived in memory only
  await expect(page).toHaveURL(/\/$/);
});

test('generate → /generating/:id → /result/:id; Back returns to the catalog', async ({ page }) => {
  await page.goto('/');
  await uploadFixturePhoto(page);
  await generateFirstPreset(page);
  await expect(page).toHaveURL(new RegExp(`/(generating|result)/${UUID}$`));

  await expectResult(page);
  await expect(page).toHaveURL(new RegExp(`/result/${UUID}$`));
  await expect(page.getByText('2/3')).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/style$/);
});

test('a reloaded /generating/:id picks up the finished result', async ({ page }) => {
  await page.goto('/');
  const id = randomUUID();
  await fakeDone(page, id);

  await page.goto(`/generating/${id}`);

  await expect(page).toHaveURL(new RegExp(`/result/${id}$`));
  await expect(page.getByRole('heading', { name: 'Your new look', exact: true })).toBeVisible();
  // No photo in memory: no "before", no "Try another style".
  await expect(page.getByText('Before', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Try another style' })).toHaveCount(0);
});

test('an id the server never saw says so, with a way to History', async ({ page }) => {
  await page.goto(`/generating/${randomUUID()}`);

  await expect(page.getByRole('heading', { name: "We couldn't find this generation" })).toBeVisible();
  await page.getByRole('button', { name: 'Open History', exact: true }).click();
  await expect(page).toHaveURL(/\/history$/);
});

test('/result/:id of an unknown generation, and a malformed id', async ({ page }) => {
  await page.goto(`/result/${randomUUID()}`);
  await expect(page.getByText('No result to show.')).toBeVisible();

  await page.goto('/result/not-a-uuid');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});

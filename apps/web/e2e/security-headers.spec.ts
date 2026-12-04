/**
 * Security headers (M1-17): present on pages, and the CSP doesn't block
 * anything the real flow needs (upload → preset → result → download →
 * history).
 */
import { expect, test } from '@playwright/test';

import { expectResult, generateFirstPreset, uploadFixturePhoto } from './helpers';

test('pages carry the security headers', async ({ request }) => {
  const res = await request.get('/');
  const h = res.headers();
  expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(h['content-security-policy']).toContain("object-src 'none'");
  expect(h['permissions-policy']).toContain('camera=(self)');
  expect(h['x-frame-options']).toBe('DENY');
  expect(h['x-content-type-options']).toBe('nosniff');
  expect(h['referrer-policy']).toBe('strict-origin-when-cross-origin');
});

test('the CSP blocks nothing on the main flow', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (msg) => {
    if (/Content Security Policy|Refused to/i.test(msg.text())) violations.push(msg.text());
  });
  await page.goto('/');
  await uploadFixturePhoto(page);
  await generateFirstPreset(page);
  await expectResult(page);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /Download/ }).click();
  await download;
  await page.goto('/');
  await page.getByRole('button', { name: 'Open history' }).click();
  await expect(page.getByRole('heading', { name: 'History' })).toBeVisible();

  expect(violations).toEqual([]);
});

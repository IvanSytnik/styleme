/**
 * Product events (M1-11): the web sends visit/upload/download with the
 * landing ?ref= and locale, and the api accepts every one of them (a 400
 * here means the client and the shared schema drifted apart).
 */
import { expect, test } from '@playwright/test';

import { expectResult, generateFirstPreset, uploadFixturePhoto } from './helpers';

test('visit, upload and download events are accepted with ref and locale', async ({ page }) => {
  const sent: { status: number; body: Record<string, unknown> }[] = [];
  page.on('response', (res) => {
    if (res.url().endsWith('/api/events')) {
      sent.push({ status: res.status(), body: res.request().postDataJSON() as Record<string, unknown> });
    }
  });

  await page.goto('/?ref=friends');
  await uploadFixturePhoto(page);
  await generateFirstPreset(page);
  await expectResult(page);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /Download/ }).click();
  await download;

  await expect.poll(() => sent.map((e) => e.body.name)).toEqual(['visit', 'upload', 'download']);
  expect(sent.every((e) => e.status === 202)).toBe(true);
  expect(sent[1]!.body).toEqual({ name: 'upload', source: 'file', ref: 'friends', locale: 'en' });
});

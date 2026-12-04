/**
 * In-app camera (M1-15). Chromium's fake capture device stands in for a
 * webcam; real iOS/Android cameras still need a manual check on devices.
 */
import { expect, test } from '@playwright/test';

test.use({
  permissions: ['camera'],
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});

test('takes a selfie with the in-app camera and continues to the catalog', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Take a photo/ }).click();

  const camera = page.getByRole('dialog', { name: 'Take a selfie' });
  await camera.getByRole('button', { name: 'Take photo' }).click();
  await camera.getByRole('button', { name: 'Retake' }).click();
  await camera.getByRole('button', { name: 'Take photo' }).click();
  await camera.getByRole('button', { name: 'Use this photo' }).click();

  await expect(camera).toBeHidden();
  await expect(page.getByRole('button', { name: 'Generate ✨' })).toBeVisible();
});

test('a blocked camera explains why and offers the picker instead', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  });
  await page.goto('/');
  await page.getByRole('button', { name: /Take a photo/ }).click();

  const camera = page.getByRole('dialog', { name: 'Take a selfie' });
  await expect(camera.getByRole('alert')).toContainText('Camera access is blocked');

  const chooser = page.waitForEvent('filechooser');
  await camera.getByRole('button', { name: 'Choose a photo instead' }).click();
  await chooser;
  await expect(camera).toBeHidden();
});

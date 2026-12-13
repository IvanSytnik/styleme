'use client';

import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { HAIRSTYLES_UI_BY_ID, type Generation } from '@styleme/shared';

import { useRouter } from '@/i18n/navigation';
import { useAppStore } from '@/lib/app-store';
import { ROUTES } from '@/lib/routes';

/**
 * Regenerate helper (Day 5, ADR-008).
 *
 * We deliberately DO NOT persist the user's original photo. Regenerate
 * therefore cannot be one-click — it needs a fresh selfie.
 *
 * Flow:
 *   1. Pre-load the store with the past generation's mode + params.
 *   2. Also pre-clear reference image (never persisted).
 *   3. Navigate to the upload screen.
 *   4. Toast a nudge so the user understands why they land there.
 *
 * When they upload a photo, the upload screen already navigates to catalog
 * on success. Because we've pre-set selectedStyleId (for preset) or
 * customPrompt (for custom), the catalog's Generate button is one tap away.
 *
 * For reference mode we can't restore the reference photo either (also
 * not persisted). The catalog opens in reference mode with an empty
 * dropzone — user re-uploads both photos. Toast makes this explicit.
 */
export function useRegenerate(): (g: Generation) => void {
  const router = useRouter();
  const setMode = useAppStore((s) => s.setMode);
  const setSelectedStyleId = useAppStore((s) => s.setSelectedStyleId);
  const setCustomPrompt = useAppStore((s) => s.setCustomPrompt);
  const setReferenceImage = useAppStore((s) => s.setReferenceImage);
  const t = useTranslations('history.regenerateToast');
  const tPresets = useTranslations('catalog.hairstyle.presets');

  return (g: Generation) => {
    setMode(g.mode);
    setSelectedStyleId(g.mode === 'preset' ? g.styleId : null);
    setCustomPrompt(g.mode === 'custom' ? g.customPrompt : null);
    setReferenceImage(null);

    switch (g.mode) {
      case 'preset':
        // Display name from the dictionary, never g.styleName (ADR-010).
        toast.info(
          g.styleId !== null && HAIRSTYLES_UI_BY_ID.has(g.styleId)
            ? t('preset', { name: tPresets(`${g.styleId}.name`) })
            : t('presetUnknown'),
        );
        break;
      case 'custom':
        toast.info(t('custom'));
        break;
      case 'reference':
        toast.info(t('reference'));
        break;
    }

    router.push(ROUTES.upload);
  };
}

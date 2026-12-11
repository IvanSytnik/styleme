'use client';

import { useCallback } from 'react';

import { useRouter } from '@/i18n/navigation';
import { useAppStore } from '@/lib/app-store';
import { ROUTES } from '@/lib/routes';

import { queueGeneration, type GenerationParams } from './generation-runner';

/**
 * The catalog's Generate (M2-06): queue a run with the photo in memory and
 * open its processing screen, which fires it. Also records the mode in the
 * store, so "Try another style" comes back to the same tab of the catalog.
 */
export function useStartGeneration(): (params: GenerationParams) => void {
  const router = useRouter();
  return useCallback(
    (params: GenerationParams) => {
      const { image, referenceImage, setMode } = useAppStore.getState();
      if (!image) {
        router.replace(ROUTES.upload);
        return;
      }
      if (params.mode === 'reference' && !referenceImage) return;
      setMode(params.mode);
      const id = queueGeneration(params, {
        photo: image.blob,
        photoUrl: image.previewUrl,
        reference: params.mode === 'reference' ? referenceImage!.blob : null,
      });
      router.push(ROUTES.generating(id));
    },
    [router],
  );
}

/**
 * Client state for the generation flow: the draft being put together.
 *
 * M2-06 (FEAT-08): which screen is showing is the URL's job now (see
 * lib/routes.ts), not this store's; `screen`, `setScreen`, `setResult`,
 * `resultUrl` and `detailGenerationId` are gone. What stays here is what
 * cannot go in a URL: the photo (a Blob, never persisted), the reference
 * photo, and the choice of mode / style / prompt. Server state (catalog,
 * balance, generations) stays in React Query; in-flight transforms live in
 * features/processing/lib/generation-runner.ts.
 *
 * `reset()` clears the draft (brand click, "Use another photo"). It no
 * longer navigates; callers push '/' themselves.
 */

'use client';

import { create } from 'zustand';

export type TransformMode = 'preset' | 'custom' | 'reference';

export interface UploadedImage {
  file: File;
  previewUrl: string;
  blob: Blob;
  width: number;
  height: number;
}

export interface ReferenceImage {
  previewUrl: string;
  blob: Blob;
}

interface AppState {
  image: UploadedImage | null;
  mode: TransformMode;
  selectedStyleId: number | null;
  customPrompt: string | null;
  referenceImage: ReferenceImage | null;

  setImage: (image: UploadedImage | null) => void;

  setMode: (mode: TransformMode) => void;
  setSelectedStyleId: (id: number | null) => void;
  setCustomPrompt: (prompt: string | null) => void;
  setReferenceImage: (ref: ReferenceImage | null) => void;

  reset: () => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  image: null,
  mode: 'preset',
  selectedStyleId: null,
  customPrompt: null,
  referenceImage: null,

  setImage: (image) => {
    const prev = get().image;
    if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
    set({ image });
  },

  setMode: (mode) => set({ mode }),

  setSelectedStyleId: (selectedStyleId) => set({ selectedStyleId }),

  setCustomPrompt: (customPrompt) => set({ customPrompt }),

  setReferenceImage: (referenceImage) => {
    const prev = get().referenceImage;
    if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
    set({ referenceImage });
  },

  reset: () => {
    const prevImage = get().image;
    if (prevImage?.previewUrl) URL.revokeObjectURL(prevImage.previewUrl);
    const prevRef = get().referenceImage;
    if (prevRef?.previewUrl) URL.revokeObjectURL(prevRef.previewUrl);
    set({
      image: null,
      mode: 'preset',
      selectedStyleId: null,
      customPrompt: null,
      referenceImage: null,
    });
  },
}));

'use client';

import { useQuery } from '@tanstack/react-query';

import type { Generation, GenerationMode } from '@styleme/shared';

import { api, ApiClientError } from '@/lib/api-client';
import { useAppStore } from '@/lib/app-store';
import { useAuth } from '@/lib/auth-provider';
import { useGenerationRun } from '@/features/processing/lib/generation-runner';

export interface ResultView {
  status: 'loading' | 'ready' | 'missing' | 'error';
  resultUrl: string | null;
  /** The "before" photo, only while it is still in memory. */
  photoUrl: string | null;
  mode: GenerationMode | null;
  styleId: number | null;
  customPrompt: string | null;
  refetch: () => void;
}

/** One generation by id, for /result/:id and /history/:id deep links. */
export function useGeneration(id: string, enabled = true) {
  const { isReady, authFailed } = useAuth();
  return useQuery<Generation>({
    queryKey: ['generation', id],
    queryFn: () => api.getGeneration(id),
    enabled: enabled && isReady && !authFailed,
    // Signed URLs last LIMITS.RESULT_SIGNED_URL_TTL_SECONDS; a cached entry
    // is refetched when the screen is opened again after a while.
    staleTime: 5 * 60 * 1000,
    retry: (count, err) => !(err instanceof ApiClientError && err.status === 404) && count < 2,
  });
}

/**
 * What /result/:id shows (M2-06). Straight from the runner when this tab
 * made the generation (with the before photo, if still in memory); else
 * from the server, after a reload or from a link (after image only).
 */
export function useResult(id: string): ResultView {
  const run = useGenerationRun(id);
  const currentPhoto = useAppStore((s) => s.image);
  const fromRun = run?.status === 'done' ? run : null;
  const query = useGeneration(id, fromRun === null);

  if (fromRun) {
    return {
      status: 'ready',
      resultUrl: fromRun.resultUrl,
      photoUrl:
        fromRun.inputs && currentPhoto?.previewUrl === fromRun.inputs.photoUrl ? fromRun.inputs.photoUrl : null,
      mode: fromRun.params?.mode ?? null,
      styleId: fromRun.params?.styleId ?? null,
      customPrompt: fromRun.params?.customPrompt ?? null,
      refetch: () => {},
    };
  }

  const g = query.data;
  const status: ResultView['status'] = g
    ? 'ready'
    : query.error instanceof ApiClientError && query.error.status === 404
      ? 'missing'
      : query.isError
        ? 'error'
        : 'loading';
  return {
    status,
    resultUrl: g?.resultUrl ?? null,
    photoUrl: null,
    mode: g?.mode ?? null,
    styleId: g?.styleId ?? null,
    customPrompt: g?.customPrompt ?? null,
    refetch: () => void query.refetch(),
  };
}

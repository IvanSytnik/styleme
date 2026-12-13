'use client';

import { useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { ERROR_CODES, type GenerationListPage } from '@styleme/shared';

import { api, ApiClientError } from '@/lib/api-client';

interface DeleteContext {
  previous: InfiniteData<GenerationListPage> | undefined;
}

/**
 * Delete mutation with optimistic UI.
 *
 * onMutate  — remove the row from the cached pages so the UI updates instantly
 * onError   — restore the cache + toast the reason
 * onSettled — refetch the first page so any server-side reconciliation lands
 *
 * We only refetch the first page (not full refetch) — deletion never
 * changes ordering of earlier pages, only their size, and the cursor-based
 * pagination handles that transparently.
 */
export function useDeleteGeneration() {
  const qc = useQueryClient();
  const t = useTranslations('history.deleteToast');
  const key = ['generations', 'infinite'] as const;

  return useMutation<{ deleted: true }, ApiClientError, string, DeleteContext>({
    mutationFn: (id: string) => api.deleteGeneration(id),

    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<InfiniteData<GenerationListPage>>(key);

      if (previous) {
        qc.setQueryData<InfiniteData<GenerationListPage>>(key, {
          ...previous,
          pages: previous.pages.map((page) => ({
            ...page,
            items: page.items.filter((g) => g.id !== id),
          })),
        });
      }

      return { previous };
    },

    onError: (err, _id, ctx) => {
      // Roll back
      if (ctx?.previous) qc.setQueryData(key, ctx.previous);
      toast.error(err.code === ERROR_CODES.NOT_FOUND ? t('alreadyDeleted') : t('failed'));
    },

    onSuccess: () => {
      toast.success(t('done'));
    },

    onSettled: () => {
      // Fire-and-forget refetch; UI already reflects the change.
      void qc.invalidateQueries({ queryKey: key });
    },
  });
}

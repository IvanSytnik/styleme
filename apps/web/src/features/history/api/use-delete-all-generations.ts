'use client';

import { useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import type { DeleteAllGenerationsResult, GenerationListPage } from '@styleme/shared';

import { api, type ApiClientError } from '@/lib/api-client';

/**
 * "Delete all my data" (M1-09): the API removes every stored image and
 * erases every prompt of the user's. Not optimistic: the list is cleared
 * only once the server confirms, because a partial failure must stay visible.
 */
export function useDeleteAllGenerations() {
  const t = useTranslations('history.deleteAll');
  const qc = useQueryClient();
  const key = ['generations', 'infinite'] as const;

  return useMutation<DeleteAllGenerationsResult, ApiClientError, void>({
    mutationFn: () => api.deleteAllGenerations(),
    onSuccess: () => {
      qc.setQueryData<InfiniteData<GenerationListPage>>(key, (prev) =>
        prev ? { ...prev, pages: [{ items: [], nextCursor: null }], pageParams: [undefined] } : prev,
      );
      toast.success(t('done'));
    },
    onError: () => {
      toast.error(t('failed'));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: key });
    },
  });
}

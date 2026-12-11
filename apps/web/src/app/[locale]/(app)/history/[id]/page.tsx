import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { HistoryDetailScreen } from '@/features/history/components/history-detail-screen';
import { isValidId } from '@/lib/route-params';
import { PRIVATE_PAGE_ROBOTS } from '@/lib/routes';

export const metadata: Metadata = { robots: PRIVATE_PAGE_ROBOTS };

export default async function HistoryDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.ReactElement> {
  const { id } = await params;
  if (!isValidId(id)) notFound();
  return <HistoryDetailScreen id={id} />;
}

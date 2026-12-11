import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { ResultScreen } from '@/features/result/components/result-screen';
import { isValidId, PRIVATE_PAGE_ROBOTS } from '@/lib/routes';

export const metadata: Metadata = { robots: PRIVATE_PAGE_ROBOTS };

export default async function ResultPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.ReactElement> {
  const { id } = await params;
  if (!isValidId(id)) notFound();
  return <ResultScreen id={id} />;
}

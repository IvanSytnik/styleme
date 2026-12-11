import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { ProcessingScreen } from '@/features/processing/components/processing-screen';
import { isValidId, PRIVATE_PAGE_ROBOTS } from '@/lib/routes';

export const metadata: Metadata = { robots: PRIVATE_PAGE_ROBOTS };

export default async function GeneratingPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.ReactElement> {
  const { id } = await params;
  if (!isValidId(id)) notFound();
  return <ProcessingScreen id={id} />;
}

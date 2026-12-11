import type { Metadata } from 'next';

import { HistoryScreen } from '@/features/history/components/history-screen';
import { PRIVATE_PAGE_ROBOTS } from '@/lib/routes';

export const metadata: Metadata = { robots: PRIVATE_PAGE_ROBOTS };

export default function HistoryPage(): React.ReactElement {
  return <HistoryScreen />;
}

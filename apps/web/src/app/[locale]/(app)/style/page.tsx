import type { Metadata } from 'next';

import { CatalogScreen } from '@/features/catalog/components/catalog-screen';
import { PRIVATE_PAGE_ROBOTS } from '@/lib/routes';

export const metadata: Metadata = { robots: PRIVATE_PAGE_ROBOTS };

export default function StylePage(): React.ReactElement {
  return <CatalogScreen />;
}

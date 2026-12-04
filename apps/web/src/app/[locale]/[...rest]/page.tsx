import { notFound } from 'next/navigation';

/**
 * Any unknown path under a locale (M1-14, UX-02). The proxy rewrites
 * unprefixed paths to /en/..., so this catches them too, and notFound()
 * renders the localized app/[locale]/not-found.tsx inside the locale
 * layout instead of Next's bare English 404.
 */
export default function CatchAllPage(): never {
  notFound();
}

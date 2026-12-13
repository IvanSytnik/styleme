import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { NextIntlClientProvider, hasLocale } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { Toaster } from 'sonner';

import { AnalyticsBridge } from '@/lib/analytics';
import { AuthProvider, AuthTokenBridge } from '@/lib/auth-provider';
import { publicEnv } from '@/lib/env';
import { QueryProvider } from '@/lib/query-provider';
import { ThemeProvider } from '@/features/theme/theme-provider';
import { routing, type AppLocale } from '@/i18n/routing';

import '../globals.css';

const OG_LOCALE: Record<AppLocale, string> = {
  en: 'en_US',
  de: 'de_DE',
  uk: 'uk_UA',
  ru: 'ru_RU',
};

/** Path of a locale's home page ('as-needed' prefix: en has none). */
const localeHome = (locale: string): string =>
  locale === routing.defaultLocale ? '/' : `/${locale}`;

/**
 * Localized title and description, canonical + hreflang alternates, and
 * Open Graph / Twitter cards (M1-14, UX-10). Icons and the manifest are
 * file conventions in app/; the OG image is public/og.png (a file-convention
 * image under [locale] resolves to a '/-/' URL). Assets come from
 * scripts/generate-brand-assets.mjs.
 */
const OG_IMAGE = { url: '/og.png', width: 1200, height: 630, alt: 'StyleMe: AI hairstyle try-on' };

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const t = await getTranslations({ locale, namespace: 'meta' });
  const title = t('title');
  const description = t('description');

  return {
    metadataBase: new URL(publicEnv.NEXT_PUBLIC_SITE_URL),
    title,
    description,
    applicationName: 'StyleMe',
    alternates: {
      canonical: localeHome(locale),
      languages: {
        ...Object.fromEntries(routing.locales.map((l) => [l, localeHome(l)])),
        'x-default': '/',
      },
    },
    openGraph: {
      type: 'website',
      siteName: 'StyleMe',
      title,
      description,
      url: localeHome(locale),
      locale: OG_LOCALE[locale],
      alternateLocale: routing.locales.filter((l) => l !== locale).map((l) => OG_LOCALE[l]),
      images: [OG_IMAGE],
    },
    twitter: { card: 'summary_large_image', title, description, images: [OG_IMAGE] },
  };
}

/** No maximumScale: pinch zoom stays available (M1-14, UX-11 / WCAG 1.4.4). */
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#09090b' },
  ],
};

export function generateStaticParams(): Array<{ locale: string }> {
  return routing.locales.map((locale) => ({ locale }));
}

interface Props {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}

/**
 * Day 7 (ADR-010 / D1): this file replaces the old `app/layout.tsx`.
 * The old file MUST be deleted, not left in place — Next resolves
 * `app/page.tsx` and `app/[locale]/page.tsx` as two different route
 * trees and a leftover would keep serving stale English-only UI at `/`
 * while this one only serves under the (as-needed) prefix. See
 * START_HERE.md smoke checklist.
 */
export default async function LocaleLayout({ children, params }: Props): Promise<React.ReactElement> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();

  return (
    <html lang={locale} suppressHydrationWarning>
      <body>
        <NextIntlClientProvider>
          <ThemeProvider>
            <AuthProvider>
              <AuthTokenBridge />
              <AnalyticsBridge />
              <QueryProvider>
                {children}
                <Toaster
                  position="bottom-right"
                  richColors
                  closeButton
                  theme="system"
                  toastOptions={{ duration: 5000 }}
                />
              </QueryProvider>
            </AuthProvider>
          </ThemeProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}

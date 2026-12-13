'use client';

/**
 * Last-resort boundary for errors in the root [locale] layout (Wave E).
 * It replaces that layout, so none of its providers, i18n messages or
 * globals.css are available. Strings are inlined per locale instead of
 * importing the message files, which would pull every locale's full
 * dictionary into the client bundle for a screen that should never show.
 */

import * as Sentry from '@sentry/nextjs';
import { useEffect, useSyncExternalStore } from 'react';

const STRINGS = {
  en: { title: 'Something went wrong', retry: 'Reload' },
  de: { title: 'Etwas ist schiefgelaufen', retry: 'Neu laden' },
  uk: { title: 'Щось пішло не так', retry: 'Перезавантажити' },
  ru: { title: 'Что-то пошло не так', retry: 'Перезагрузить' },
} as const;

type Locale = keyof typeof STRINGS;

function localeFromPath(): Locale {
  const segment = window.location.pathname.split('/')[1];
  return segment && segment in STRINGS ? (segment as Locale) : 'en';
}

const noSubscribe = (): (() => void) => () => {};

interface Props {
  error: Error & { digest?: string };
}

export default function GlobalError({ error }: Props): React.ReactElement {
  // 'en' on the server (no window) and during hydration, then the URL locale.
  const locale = useSyncExternalStore(noSubscribe, localeFromPath, (): Locale => 'en');

  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  const s = STRINGS[locale];

  return (
    <html lang={locale}>
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'grid',
          placeItems: 'center',
          fontFamily: 'system-ui, sans-serif',
          background: '#ffffff',
          color: '#18181b',
        }}
      >
        <main role="alert" style={{ textAlign: 'center', padding: 24 }}>
          <h1 style={{ fontSize: '1.25rem', margin: '0 0 16px' }}>{s.title}</h1>
          {/* A full reload, not unstable_retry: the root layout itself failed. */}
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              padding: '10px 20px',
              border: 'none',
              borderRadius: 8,
              background: 'linear-gradient(135deg, #ec4899 0%, #8b5cf6 100%)',
              color: '#fafafa',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {s.retry}
          </button>
        </main>
      </body>
    </html>
  );
}

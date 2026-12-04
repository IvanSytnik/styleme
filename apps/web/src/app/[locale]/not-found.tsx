import { useLocale, useTranslations } from 'next-intl';

import { routing } from '@/i18n/routing';

import styles from './error.module.css';

/** Localized 404 (M1-14, UX-02). Rendered inside the locale layout. */
export default function NotFound(): React.ReactElement {
  const t = useTranslations('notFound');
  const locale = useLocale();
  // A plain link, not client navigation: the app shell starts fresh.
  const home = locale === routing.defaultLocale ? '/' : `/${locale}`;

  return (
    <main className={styles.box}>
      <h1 className={styles.title}>{t('title')}</h1>
      <p className={styles.body}>{t('body')}</p>
      <a className={styles.retry} href={home}>
        {t('home')}
      </a>
    </main>
  );
}

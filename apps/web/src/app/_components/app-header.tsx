'use client';

import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';

import { usePathname, useRouter } from '@/i18n/navigation';
import { api } from '@/lib/api-client';
import { useAppStore } from '@/lib/app-store';
import { useAuth } from '@/lib/auth-provider';
import { publicEnv } from '@/lib/env';
import { ROUTES } from '@/lib/routes';
import { ThemeSwitcher } from '@/features/theme/components/theme-switcher';
import { LanguageSwitcher } from '@/features/theme/components/language-switcher';
import { WatchAdButton } from '@/features/rewards/components/watch-ad-button';

import { BurgerMenu } from './burger-menu';

import styles from './app-header.module.css';

/**
 * Top header — visible on every screen.
 *
 * Day 6 (ADR-009): the Watch-ad button is now live (provider-driven).
 * See features/rewards/. When NEXT_PUBLIC_AD_PROVIDER=off it renders
 * the Day 4 "Coming soon" state.
 * Day 7: strings moved to i18n (`header.*`); LanguageSwitcher added.
 * Day 9 Wave B (Lesson 30): below 640px, `.desktopControls` (History /
 * WatchAd / Language / Theme) is CSS-hidden and `BurgerMenu` — CSS-hidden
 * above 640px — takes over via its own drawer. See burger-menu.tsx for
 * the mount-duplication trade-off this implies.
 * M1-14 (UX-07): the credit balance stays visible on phones (it used to be
 * hidden below 640px).
 * M2-06: navigation goes through the URL. The brand clears the draft and
 * opens /, History opens /history; a generation in flight keeps running.
 */
export function AppHeader(): React.ReactElement {
  const t = useTranslations('header');
  const reset = useAppStore((s) => s.reset);
  const router = useRouter();
  const pathname = usePathname();
  const { isReady, authFailed } = useAuth();

  const balance = useQuery({
    queryKey: ['balance'],
    queryFn: () => api.getBalance(),
    enabled: isReady && !authFailed,
    staleTime: 30_000,
  });

  const showHistoryButton = pathname !== ROUTES.history && !pathname.startsWith(`${ROUTES.history}/`);
  const openHistory = (): void => router.push(ROUTES.history);
  const goHome = (): void => {
    reset();
    router.push(ROUTES.upload);
  };

  return (
    <header className={styles.header}>
      <button
        type="button"
        className={styles.brand}
        onClick={goHome}
        aria-label={t('brandHomeAriaLabel')}
      >
        <span className={styles.brandMark} aria-hidden="true" />
        <span className={styles.brandName}>StyleMe</span>
      </button>

      <div className={styles.right}>
        {balance.isSuccess && (
          <div className={styles.balance} aria-label={t('creditsAriaLabel')}>
            <span className={styles.balanceItem}>
              {/* Phones: icon + numbers only; the labels don't fit at 320 px. */}
              <span className={styles.balanceIcon} aria-hidden="true">
                ✨
              </span>
              <span className={styles.balanceLabel}>{t('freeLabel')}</span>
              <span className={styles.balanceValue}>
                {balance.data.freeRemaining}/{balance.data.freeDaily}
              </span>
            </span>
            {balance.data.rewarded > 0 && (
              <span className={styles.balanceItem}>
                <span className={styles.balanceLabel}>{t('bonusLabel')}</span>
                <span className={styles.balanceValue}>+{balance.data.rewarded}</span>
              </span>
            )}
          </div>
        )}

        <div className={styles.desktopControls}>
          {showHistoryButton && (
            <button
              type="button"
              className={styles.historyButton}
              onClick={openHistory}
              aria-label={t('openHistoryAriaLabel')}
            >
              <span aria-hidden="true">🕘</span>
              <span className={styles.historyLabel}>{t('historyLabel')}</span>
            </button>
          )}

          <WatchAdButton />

          {publicEnv.NEXT_PUBLIC_FEEDBACK_URL && (
            <a
              className={styles.historyButton}
              href={publicEnv.NEXT_PUBLIC_FEEDBACK_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span aria-hidden="true">💬</span>
              <span className={styles.historyLabel}>{t('feedback')}</span>
            </a>
          )}

          <LanguageSwitcher />

          <ThemeSwitcher />
        </div>

        <BurgerMenu
          showHistoryButton={showHistoryButton}
          onOpenHistory={openHistory}
          historyLabel={t('historyLabel')}
          openHistoryAriaLabel={t('openHistoryAriaLabel')}
        />
      </div>
    </header>
  );
}

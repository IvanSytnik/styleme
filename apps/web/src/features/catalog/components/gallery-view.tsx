'use client';

import { useId, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import {
  FEMALE_HAIRSTYLES,
  MALE_HAIRSTYLES,
  type Gender,
  type HairstyleListItem,
} from '@styleme/shared';

import { useAppStore } from '@/lib/app-store';
import { rovingKeyDown, rovingTabIndex } from '@/lib/roving-focus';
import { useStartGeneration } from '@/features/processing/lib/use-start-generation';

import styles from './gallery-view.module.css';

/**
 * Gallery view (Day 3 flow preserved).
 *
 * Sets mode=preset + selectedStyleId, then navigates to processing.
 * The processing screen runs the mutation on mount.
 *
 * Day 7 (ADR-010 / D2): style names no longer come from `@styleme/shared`
 * (the `name` field was removed) — resolved here via i18n, keyed by the
 * same numeric `id` that's already the DB/API identity.
 */
const GENDERS = ['female', 'male'] as const;

export function GalleryView(): React.ReactElement {
  const t = useTranslations('catalog');
  const tPresets = useTranslations('catalog.hairstyle.presets');

  const selectedStyleId = useAppStore((s) => s.selectedStyleId);
  const setSelectedStyleId = useAppStore((s) => s.setSelectedStyleId);
  const startGeneration = useStartGeneration();

  const [gender, setGender] = useState<Gender>('female');
  const gridId = useId();

  const list: readonly HairstyleListItem[] = useMemo(
    () => (gender === 'female' ? FEMALE_HAIRSTYLES : MALE_HAIRSTYLES),
    [gender],
  );

  function start(): void {
    if (selectedStyleId === null) return;
    startGeneration({ mode: 'preset', styleId: selectedStyleId, customPrompt: null });
  }

  return (
    <div className={styles.root}>
      <div className={styles.tabs} role="tablist" aria-label={t('genderTabsLabel')}>
        {GENDERS.map((g, index) => (
          <button
            key={g}
            type="button"
            role="tab"
            aria-selected={gender === g}
            aria-controls={gridId}
            tabIndex={rovingTabIndex(index, GENDERS.indexOf(gender))}
            onKeyDown={rovingKeyDown(index, GENDERS.length, (i) => setGender(GENDERS[i]!))}
            className={`${styles.tab} ${gender === g ? styles.tabActive : ''}`}
            onClick={() => setGender(g)}
          >
            {g === 'female' ? t('genderFemale') : t('genderMale')}
          </button>
        ))}
      </div>

      <div id={gridId} className={styles.grid} role="radiogroup" aria-label={t('hairstyleRadioGroupLabel')}>
        {list.map((style, index) => (
          <button
            key={style.id}
            type="button"
            role="radio"
            aria-checked={selectedStyleId === style.id}
            tabIndex={rovingTabIndex(index, list.findIndex((s) => s.id === selectedStyleId))}
            onKeyDown={rovingKeyDown(index, list.length, (i) => setSelectedStyleId(list[i]!.id))}
            className={`${styles.card} ${selectedStyleId === style.id ? styles.cardSelected : ''}`}
            onClick={() => setSelectedStyleId(style.id)}
          >
            <span className={styles.cardEmoji} aria-hidden="true">
              {style.emoji}
            </span>
            <span className={styles.cardName}>{tPresets(`${style.id}.name`)}</span>
          </button>
        ))}
      </div>

      <button
        type="button"
        className={styles.generateButton}
        onClick={start}
        disabled={selectedStyleId === null}
      >
        {t('generateButton')}
      </button>
    </div>
  );
}

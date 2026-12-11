import type { TFunction } from 'i18next';

/** Rates offered for savings: the same figures as the pension growth choices. */
export const SAVINGS_GROWTH_RATES = [3, 5, 7];

/**
 * What the forecast assumes about ISAs and other savings (#12057): shown where
 * growth is chosen and next to the verdict, so the two cannot disagree.
 */
export const savingsGrowthText = (t: TFunction, pct: number | undefined) =>
  pct === undefined
    ? t('pensionForecast.savingsGrowth.flat')
    : t('pensionForecast.savingsGrowth.rate', { rate: pct });

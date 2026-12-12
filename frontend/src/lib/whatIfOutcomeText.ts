import type { TFunction } from 'i18next';
import type { WhatIfOutcome } from '../utils/pensionWhatIf';

/**
 * One what-if's savings outcome, as a phrase that follows its label (#12076).
 * The what-if lines (`utils/whatIfLines.ts`, used beside the verdict and in
 * the plan summary) and the survivor what-if (#12097) share it.
 */
export function whatIfOutcomeText(
  t: TFunction,
  outcome: WhatIfOutcome,
  formatMoney: (value: number) => string
): string {
  const { runOutYear, lowest, left, usedUpYear, thin, ages } = outcome;
  if (runOutYear === undefined) return t('pensionForecast.compare.unknown');
  if (runOutYear !== null) {
    return t('pensionForecast.compare.runOut', {
      year: runOutYear,
      ages,
      lowest: formatMoney(lowest ?? 0),
    });
  }
  let key = usedUpYear === null ? 'lasts' : 'usedUp';
  if (thin) key = 'thin';
  // No least figure to name when the plan never gets tighter than it starts.
  if (lowest === null) key = `${key}Left`;
  return t(`pensionForecast.compare.${key}`, {
    year: usedUpYear,
    lowest: formatMoney(lowest ?? 0),
    left: formatMoney(left ?? 0),
  });
}

import type { TFunction } from 'i18next';
import {
  agesIn,
  savingsOutlook,
  type CashflowPerson,
  type CashflowRow,
} from '../utils/pensionCashflow';

/**
 * The one-line savings verdict for a household cashflow (#11869): whether the
 * savings last, and how low they get. Pension Forecast and the plan status
 * (#12071) both word it here, so the two cannot disagree. Null when no row has
 * a known balance.
 */
export function savingsVerdictText(
  t: TFunction,
  rows: CashflowRow[],
  people: CashflowPerson[],
  formatMoney: (value: number) => string
): string | null {
  const outlook = savingsOutlook(rows);
  if (!outlook) return null;
  const last = rows[rows.length - 1].year;
  if (outlook.runOutYear !== null) {
    return t('pensionForecast.combine.savingsRunOut', {
      year: outlook.runOutYear,
      ages: agesIn(people, outlook.runOutYear),
    });
  }
  return t(
    outlook.thin
      ? 'pensionForecast.combine.savingsThin'
      : 'pensionForecast.combine.savingsLast',
    {
      year: last,
      ages: agesIn(people, last),
      lowest: formatMoney(Math.max(0, outlook.lowest.balance)),
      lowestYear: outlook.lowest.year,
    }
  );
}

/** The forecast's money format: pounds and pence, as the page shows them. */
export const planMoneyFormatter = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: 'GBP',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export const formatPlanMoney = (value: number) =>
  planMoneyFormatter.format(value);

const projectedMoneyFormatter = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: 'GBP',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

/**
 * A projected figure on screen: whole pounds, as pence years ahead claim an
 * accuracy the forecast does not have (#12129). Display only: calculations,
 * CSVs, the working and balances recorded today stay exact.
 */
export const formatProjectedMoney = (value: number) =>
  // Anything that rounds to nothing reads "£0", never "-£0".
  projectedMoneyFormatter.format(Math.abs(value) < 0.5 ? 0 : value);

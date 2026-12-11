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

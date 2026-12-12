import type { TFunction } from 'i18next';
import {
  agesIn,
  savingsOutlook,
  type CashflowPerson,
  type CashflowRow,
  type MoneyLeft,
} from '../utils/pensionCashflow';

/**
 * The savings verdict for a household cashflow (#11869): whether the money
 * lasts, and what is left at the end (#12184). Pension Forecast and the plan
 * status (#12071) both word it here, so the two cannot disagree. Null when no
 * row has a known balance.
 */
export function savingsVerdictText(
  t: TFunction,
  rows: CashflowRow[],
  people: CashflowPerson[],
  formatMoney: (value: number) => string
): string | null {
  const outlook = savingsOutlook(rows);
  if (!outlook) return null;
  const { runOutYear, usedUpYear, thin, end } = outlook;
  const last = rows[rows.length - 1].year;
  const total = end.savings + end.pots + end.locked;
  if (runOutYear !== null) {
    const text = t('pensionForecast.combine.savingsRunOut', {
      year: runOutYear,
      ages: agesIn(people, runOutYear),
    });
    const pots = end.pots + end.locked;
    if (pots < 0.5) return text;
    const left = t('pensionForecast.combine.potsAfterRunOut', {
      pots: formatMoney(pots),
      year: end.year,
    });
    return `${text} ${left}`;
  }
  let headline = 'savingsLast';
  if (usedUpYear !== null) headline = 'savingsUsedUp';
  if (thin) headline = 'savingsThin';
  const text = t(`pensionForecast.combine.${headline}`, {
    year: last,
    ages: agesIn(people, last),
    usedUpYear,
  });
  const left = t('pensionForecast.combine.moneyLeftAtEnd', {
    year: end.year,
    total: formatMoney(total),
  });
  return `${text} ${left}`;
}

/**
 * What leaving out the expected lump sums does to the money left at the end,
 * in one sentence (#12185). Null when the two figures read the same once
 * formatted, or either balance is unknown.
 */
export function lumpSumEndText(
  t: TFunction,
  rows: CashflowRow[],
  without: CashflowRow[],
  formatMoney: (value: number) => string
): string | null {
  const withEnd = savingsOutlook(rows)?.end;
  const outlook = savingsOutlook(without);
  if (!withEnd || !outlook) return null;
  const left = ({ savings, pots, locked }: MoneyLeft) =>
    formatMoney(savings + pots + locked);
  const amount = left(outlook.end);
  const instead = left(withEnd);
  if (amount === instead) return null;
  const key =
    outlook.runOutYear === null ? 'lumpSumsEndLasts' : 'lumpSumsEndRunOut';
  return t(`pensionForecast.combine.${key}`, {
    amount,
    instead,
    year: outlook.runOutYear,
  });
}

/**
 * The sentences behind the headline, for "How this is worked out": the lowest
 * point, when the plan gets tighter than it starts, and the end of the plan,
 * each split into pots and savings. Empty when the money runs out or no balance
 * is known. The two count pots differently on purpose: the lowest point is the
 * margin, so it counts what can be drawn then and names locked pots apart; the
 * end counts all that is left.
 */
export function savingsVerdictDetail(
  t: TFunction,
  rows: CashflowRow[],
  formatMoney: (value: number) => string
): string[] {
  const outlook = savingsOutlook(rows);
  if (!outlook || outlook.runOutYear !== null) return [];
  const { lowestMoney, end } = outlook;
  const sentence = (key: string, money: MoneyLeft, pots: number) =>
    t(`pensionForecast.combine.${key}`, {
      year: money.year,
      total: formatMoney(money.savings + pots),
      pots: formatMoney(pots),
      savings: formatMoney(money.savings),
    });
  const atEnd = () => sentence('moneyAtEnd', end, end.pots + end.locked);
  if (!lowestMoney) return [atEnd()];
  const locked =
    lowestMoney.locked < 0.5
      ? []
      : [
          t('pensionForecast.combine.moneyLocked', {
            locked: formatMoney(lowestMoney.locked),
          }),
        ];
  if (lowestMoney.year === end.year) {
    return [sentence('moneyLowestAtEnd', end, end.pots), ...locked];
  }
  return [
    sentence('moneyLowest', lowestMoney, lowestMoney.pots),
    ...locked,
    atEnd(),
  ];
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

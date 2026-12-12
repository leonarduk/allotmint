import type { TFunction } from 'i18next';
import {
  agesIn,
  savingsOutlook,
  type CashflowPerson,
  type CashflowRow,
  type MoneyLeft,
  type SavingsOutlook,
} from '../utils/pensionCashflow';

/**
 * The savings verdict for a household cashflow (#11869): whether the money
 * lasts, and what is left in pension pots and savings at the lowest point and
 * at the end (#12119). Pension Forecast and the plan status (#12071) both word
 * it here, so the two cannot disagree. Null when no row has a known balance.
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
  return [text, ...moneyLeftText(t, outlook, formatMoney)].join(' ');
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
 * The sentences giving the lowest point and the end of the plan. The two count
 * pots differently on purpose: the lowest point is the margin, so it counts what
 * can be drawn then and names locked pots apart; the end counts all that is left.
 */
function moneyLeftText(
  t: TFunction,
  { lowestMoney, end }: SavingsOutlook,
  formatMoney: (value: number) => string
): string[] {
  const sentence = (key: string, money: MoneyLeft, pots: number) =>
    t(`pensionForecast.combine.${key}`, {
      year: money.year,
      total: formatMoney(money.savings + pots),
      pots: formatMoney(pots),
      savings: formatMoney(money.savings),
    });
  const locked = (money: MoneyLeft) =>
    money.locked < 0.5
      ? []
      : [
          t('pensionForecast.combine.moneyLocked', {
            locked: formatMoney(money.locked),
          }),
        ];
  if (lowestMoney.year === end.year) {
    return [
      sentence('moneyLowestAtEnd', end, end.pots),
      ...locked(lowestMoney),
    ];
  }
  return [
    sentence('moneyLowest', lowestMoney, lowestMoney.pots),
    ...locked(lowestMoney),
    sentence('moneyAtEnd', end, end.pots + end.locked),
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

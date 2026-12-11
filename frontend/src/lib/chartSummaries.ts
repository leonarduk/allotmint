// One sentence per Pension Forecast chart, worked out from the rows the chart
// draws, for readers who cannot see it (#12128).
import type { TFunction } from 'i18next';
import type { PensionForecastYear } from '../api';
import {
  settledAmount,
  type CashflowPerson,
  type CashflowRow,
} from '../utils/pensionCashflow';

type FormatMoney = (value: number) => string;

export function incomeSummary(
  t: TFunction,
  years: PensionForecastYear[],
  formatMoney: FormatMoney
): string {
  return t('charts.incomeSummary', {
    from: years[0].age,
    to: years[years.length - 1].age,
    state: formatMoney(Math.max(...years.map((year) => year.income))),
    pot: formatMoney(Math.max(...years.map((year) => year.pot_income ?? 0))),
  });
}

export function cashflowSummary(
  t: TFunction,
  rows: CashflowRow[],
  formatMoney: FormatMoney
): string {
  if (rows.length === 0) return '';
  // The stacked bars: each person's income, lump sums and savings used.
  const moneyIn = rows.map(
    (row) =>
      row.people.reduce((sum, entry) => sum + entry.income, 0) +
      row.lumpSum +
      row.savingsUsed
  );
  const spending = rows.flatMap((row) =>
    row.spending === null ? [] : [row.spending]
  );
  return t(
    spending.length
      ? 'charts.cashflowSummary'
      : 'charts.cashflowSummaryNoSpend',
    {
      from: rows[0].year,
      to: rows[rows.length - 1].year,
      low: formatMoney(Math.min(...moneyIn)),
      high: formatMoney(Math.max(...moneyIn)),
      spending: spending.length ? formatMoney(Math.max(...spending)) : '',
    }
  );
}

export function withdrawalSummary(
  t: TFunction,
  rows: CashflowRow[],
  formatMoney: FormatMoney
): string {
  const drawn = rows
    .map((row) => ({
      year: row.year,
      amount: row.taxFreeDrawn + row.taxableDrawn + row.savingsUsed,
    }))
    .filter((row) => row.amount >= 0.5);
  if (drawn.length === 0) return '';
  const peak = drawn.reduce((best, row) =>
    row.amount > best.amount ? row : best
  );
  return t('charts.withdrawalSummary', {
    from: drawn[0].year,
    to: drawn[drawn.length - 1].year,
    total: formatMoney(drawn.reduce((sum, row) => sum + row.amount, 0)),
    peak: formatMoney(peak.amount),
    peakYear: peak.year,
  });
}

export function wealthSummary(
  t: TFunction,
  rows: CashflowRow[],
  people: CashflowPerson[],
  formatMoney: FormatMoney
): string {
  // Years with unknown savings would understate the total, so they are left
  // out unless no year has a savings figure at all.
  const known = rows.filter((row) => row.balance !== null);
  const totals = (known.length ? known : rows).map((row) => ({
    year: row.year,
    total: people.reduce(
      (sum, person) =>
        sum +
        Math.max(
          row.pensionPots.find((pot) => pot.owner === person.owner)?.balance ??
            0,
          0
        ),
      settledAmount(row.balance) ?? 0
    ),
  }));
  if (totals.length === 0) return '';
  const first = totals[0];
  const last = totals[totals.length - 1];
  const peak = totals.reduce((best, row) =>
    row.total > best.total ? row : best
  );
  return t(
    known.length ? 'charts.wealthSummary' : 'charts.wealthSummaryPotsOnly',
    {
      from: first.year,
      to: last.year,
      start: formatMoney(first.total),
      end: formatMoney(last.total),
      peak: formatMoney(peak.total),
      peakYear: peak.year,
    }
  );
}

export function readinessTrendSummary(
  t: TFunction,
  points: Array<{ run_date: string; sustainable_income_gbp?: number | null }>,
  formatMoney: FormatMoney
): string {
  const first = points[0];
  const last = points[points.length - 1];
  return t('charts.trendSummary', {
    runs: points.length,
    from: first.run_date,
    to: last.run_date,
    start: formatMoney(first.sustainable_income_gbp ?? 0),
    end: formatMoney(last.sustainable_income_gbp ?? 0),
  });
}

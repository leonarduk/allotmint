import type { CashflowPerson, CashflowRow } from './pensionCashflow';

/** One person's slice of a charted year, so the chart can name their age. */
export type ChartPerson = {
  owner: string;
  name: string;
  age: number;
  income: number;
};

export type ChartPoint = {
  year: number;
  people: ChartPerson[];
  lumpSum: number;
  /** Savings drawn this year to cover spending, shown as part of income. */
  savingsUsed: number;
  /** Pension withdrawn this year free of income tax. */
  taxFreeDrawn: number;
  /** Pension withdrawn this year and taxed as income. */
  taxableDrawn: number;
  /** Other income before tax, already part of each person's income. */
  otherIncome?: number;
  /** Annuity income before tax, already part of each person's income. */
  annuityIncome?: number;
  spending: number | null;
  net: number | null;
  balance: number | null;
  /** `person0`, `person1`, ... the stacked bar each person's income is drawn in. */
  [series: string]: unknown;
};

/** The chart plots years, so the ages are the row's own age, never recomputed. */
export function chartPoints(
  rows: CashflowRow[],
  people: CashflowPerson[]
): ChartPoint[] {
  return rows.map((row) => {
    const point: ChartPoint = {
      year: row.year,
      people: row.people.map((entry, i) => ({
        owner: people[i].owner,
        name: people[i].name,
        age: entry.age,
        income: entry.income,
      })),
      lumpSum: row.lumpSum,
      savingsUsed: row.savingsUsed,
      taxFreeDrawn: row.taxFreeDrawn,
      taxableDrawn: row.taxableDrawn,
      spending: row.spending,
      net: row.net,
      balance: row.balance,
      ...(row.otherIncome ? { otherIncome: row.otherIncome } : {}),
      ...(row.annuityIncome ? { annuityIncome: row.annuityIncome } : {}),
    };
    row.people.forEach((entry, i) => {
      point[`person${i}`] = Math.round(entry.income);
    });
    return point;
  });
}

import { createInstance } from 'i18next';
import { describe, expect, it } from 'vitest';

import en from '@/locales/en/translation.json';
import {
  cashflowSummary,
  incomeSummary,
  readinessTrendSummary,
  wealthSummary,
  withdrawalSummary,
} from '@/lib/chartSummaries';
import type { CashflowPerson, CashflowRow } from '@/utils/pensionCashflow';

const i18n = createInstance();
void i18n.init({
  lng: 'en',
  resources: { en: { translation: en } },
  interpolation: { escapeValue: false },
});
const t = i18n.t;
const money = (value: number) => `£${value}`;
const people = [{ owner: 'alex', name: 'Alex' }] as CashflowPerson[];

function row(year: number, fields: Partial<CashflowRow> = {}): CashflowRow {
  return {
    year,
    people: [{ income: 100 }],
    lumpSum: 0,
    savingsUsed: 0,
    spending: 300,
    balance: 1000,
    taxFreeDrawn: 0,
    taxableDrawn: 0,
    pensionPots: [{ owner: 'alex', balance: 5000 }],
    ...fields,
  } as CashflowRow;
}

describe('chart summaries', () => {
  it('gives the peak of each income line', () => {
    const text = incomeSummary(
      t,
      [
        { age: 60, income: 0, pot_income: 500 },
        { age: 67, income: 900, pot_income: 200 },
      ],
      money
    );
    expect(text).toContain('From age 60 to 67');
    expect(text).toContain('up to £900 a year');
    expect(text).toContain('pot up to £500');
  });

  it('counts every stacked bar as money coming in', () => {
    const rows = [row(2030), row(2031, { lumpSum: 50, savingsUsed: 25 })];
    expect(cashflowSummary(t, rows, money)).toBe(
      'From 2030 to 2031, the money coming in each year, including lump sums and savings used, ranges from £100 to £175, against spending of up to £300 a year.'
    );
    expect(
      cashflowSummary(t, [row(2030, { spending: null })], money)
    ).not.toContain('spending');
  });

  it('totals the withdrawals and names the largest year', () => {
    const rows = [
      row(2030),
      row(2031, { taxFreeDrawn: 10, taxableDrawn: 20 }),
      row(2032, { savingsUsed: 70 }),
    ];
    expect(withdrawalSummary(t, rows, money)).toBe(
      'From 2031 to 2032, £100 in all is taken from pensions and savings, with the most, £70, in 2032.'
    );
  });

  it('adds pots and savings, leaving out years with unknown savings', () => {
    const rows = [
      row(2029, { balance: null }),
      row(2030),
      row(2031, { balance: 3000 }),
      row(2032, { balance: 0, pensionPots: [] }),
    ];
    expect(wealthSummary(t, rows, people, money)).toBe(
      'Pension pots and savings together go from £6000 in 2030 to £0 in 2032, with a high of £8000 in 2031.'
    );
  });

  it('says when only pots can be counted', () => {
    const text = wealthSummary(
      t,
      [row(2030, { balance: null })],
      people,
      money
    );
    expect(text).toContain('counting pension pots only: from £5000');
  });

  it('compares the first and last readiness runs', () => {
    const text = readinessTrendSummary(
      t,
      [
        { run_date: '2026-01-01', sustainable_income_gbp: 10 },
        { run_date: '2026-02-01', sustainable_income_gbp: 20 },
      ],
      money
    );
    expect(text).toBe(
      'Across 2 test runs from 2026-01-01 to 2026-02-01, the highest real income a year went from £10 to £20.'
    );
  });
});

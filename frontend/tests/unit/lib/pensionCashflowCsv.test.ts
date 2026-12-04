import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildCashflowCsv,
  downloadCashflowCsv,
} from '@/lib/pensionCashflowCsv';
import type { CashflowPerson, CashflowRow } from '@/utils/pensionCashflow';

function person(name: string): CashflowPerson {
  return { owner: name.toLowerCase(), name } as unknown as CashflowPerson;
}

function row(overrides: Partial<CashflowRow> = {}): CashflowRow {
  return {
    year: 2026,
    people: [
      { age: 60, income: 24000.5, tax: 0, status: 'retired', potEmpty: false },
    ],
    total: 24000.5,
    lumpSum: 0,
    spending: 30000,
    net: -5999.5,
    balance: 50000,
    savingsUsed: 5999.5,
    pensionPot: 100000,
    pensionPots: [{ owner: 'alex', balance: 100000 }],
    gap: -5999.5,
    survivor: false,
    emptied: [],
    ...overrides,
  };
}

describe('buildCashflowCsv', () => {
  it('writes the chart columns with one row per year', () => {
    const csv = buildCashflowCsv([row()], [person('Alex')]);

    expect(csv).toBe(
      [
        '"year","Alex age","Alex status","Alex income","Alex tax","lump_sums",' +
          '"savings_used","total_income","spending","net","savings_balance",' +
          '"pension_pot"',
        '"2026","60","retired","24000.50","0.00","0.00","5999.50","24000.50",' +
          '"30000.00","-5999.50","50000.00","100000.00"',
        '',
      ].join('\r\n')
    );
  });

  it('gives each person their own age, income and tax columns', () => {
    const csv = buildCashflowCsv(
      [
        row({
          people: [
            { age: 60, income: 1000, tax: 100, status: 'retired', potEmpty: false },
            { age: 58, income: 2000, tax: 200, status: 'working', potEmpty: false },
          ],
          total: 3000,
        }),
      ],
      [person('Alex'), person('Beth')]
    );

    expect(csv).toContain('"Alex age","Alex status","Alex income","Alex tax"');
    expect(csv).toContain('"Beth age","Beth status","Beth income","Beth tax"');
    expect(csv).toContain('"60","retired","1000.00","100.00"');
    expect(csv).toContain('"58","working","2000.00","200.00"');
  });

  it('leaves spending, net and the balance blank while they are unknown', () => {
    const csv = buildCashflowCsv(
      [row({ spending: null, net: null, balance: null, gap: null })],
      [person('Alex')]
    );

    expect(csv).toContain(
      '"24000.50","0.00","0.00","5999.50","24000.50","","","","100000.00"'
    );
  });

  it('keeps a comma in a name inside one cell', () => {
    const csv = buildCashflowCsv([row()], [person('Alex, Jr')]);

    expect(csv).toContain('"Alex, Jr age"');
  });
});

describe('downloadCashflowCsv', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('downloads the years covered by the chart as one file', async () => {
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:cashflow');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      function (this: HTMLAnchorElement) {
        clicked.push(this);
      }
    );

    const rows = [row(), row({ year: 2027 })];
    downloadCashflowCsv(rows, [person('Alex')]);

    expect(clicked).toHaveLength(1);
    expect(clicked[0].download).toBe('pension-cashflow-2026-2027.csv');
  });
});

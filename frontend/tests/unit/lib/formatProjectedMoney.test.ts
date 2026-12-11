import { describe, expect, it } from 'vitest';

import { buildCashflowCsv } from '@/lib/pensionCashflowCsv';
import {
  formatPlanMoney,
  formatProjectedMoney,
} from '@/lib/savingsVerdictText';
import type { CashflowPerson, CashflowRow } from '@/utils/pensionCashflow';

// Compared by digits, so the runner's locale cannot change the answer.
const digits = (text: string) => text.replace(/[^\d.-]/g, '');

describe('formatProjectedMoney (#12129)', () => {
  it('rounds a projected figure to whole pounds', () => {
    expect(digits(formatProjectedMoney(123456.49))).toBe('123456');
    expect(digits(formatProjectedMoney(123456.5))).toBe('123457');
    expect(digits(formatProjectedMoney(-1234.56))).toBe('-1235');
  });

  it('never shows a minus sign on nothing', () => {
    expect(formatProjectedMoney(-0.4)).toBe(formatProjectedMoney(0));
  });

  it('leaves recorded balances their pence', () => {
    expect(digits(formatPlanMoney(773428.88))).toBe('773428.88');
  });

  it('does not reach the cashflow CSV, which keeps pence', () => {
    const row = {
      year: 2050,
      people: [{ age: 70, income: 1000.25, tax: 0, status: 'retired' }],
      total: 1000.25,
      lumpSum: 0,
      spending: 900.75,
      net: 99.5,
      balance: 5000.49,
      savingsUsed: 0,
      taxFreeDrawn: 0,
      taxableDrawn: 0,
      pensionPot: 100.51,
    } as unknown as CashflowRow;
    const csv = buildCashflowCsv(
      [row],
      [{ owner: 'alex', name: 'Alex Example' } as unknown as CashflowPerson]
    );

    expect(csv).toContain('"1000.25","900.75","99.50","5000.49","100.51"');
  });
});

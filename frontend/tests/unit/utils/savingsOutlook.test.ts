import { describe, expect, it } from 'vitest';

import {
  isShortfall,
  savingsOutlook,
  settledAmount,
  type CashflowRow,
} from '@/utils/pensionCashflow';

function rows(balances: number[], spending = 30000): CashflowRow[] {
  return balances.map(
    (balance, i) => ({ year: 2040 + i, spending, balance }) as CashflowRow
  );
}

describe('savingsOutlook margin (#11886)', () => {
  it('is comfortable when the lowest balance is a healthy share of spending', () => {
    const o = savingsOutlook(rows([100000, 60000, 20000]))!;
    expect(o.runOutYear).toBeNull();
    expect(o.thin).toBe(false);
  });

  it('flags no margin when the lowest balance is only a sliver of a year', () => {
    expect(savingsOutlook(rows([50000, 2000]))!.thin).toBe(true);
  });

  it('flags no margin, not a run-out, for a balance of -£0.04', () => {
    const o = savingsOutlook(rows([50000, -0.04]))!;
    expect(o.runOutYear).toBeNull();
    expect(o.thin).toBe(true);
  });

  it('reports a run-out year and is not thin', () => {
    const o = savingsOutlook(rows([50000, -5000]))!;
    expect(o.runOutYear).toBe(2041);
    expect(o.thin).toBe(false);
  });

  it('falls back to a 50p margin when spending is unknown', () => {
    const unknown = (b: number[]) =>
      b.map(
        (balance, i) =>
          ({ year: 2040 + i, spending: null, balance }) as CashflowRow
      );
    expect(savingsOutlook(unknown([100, 0.4]))!.thin).toBe(true);
    expect(savingsOutlook(unknown([100, 0.6]))!.thin).toBe(false);
  });

  it('is not thin when the lowest balance equals the margin exactly', () => {
    expect(savingsOutlook(rows([50000, 3000]))!.thin).toBe(false);
  });
});

describe('the 50p nil tolerance (#12068)', () => {
  it('is a shortfall only past 50p below zero', () => {
    expect(isShortfall(-0.5)).toBe(false);
    expect(isShortfall(-0.51)).toBe(true);
    expect(isShortfall(null)).toBe(false);
  });

  it('settles only the negatives within rounding', () => {
    expect(settledAmount(-0.5)).toBe(0);
    expect(settledAmount(-0)).toBe(0);
    expect(settledAmount(-0.51)).toBe(-0.51);
    expect(settledAmount(0.4)).toBe(0.4);
    expect(settledAmount(null)).toBeNull();
  });
});

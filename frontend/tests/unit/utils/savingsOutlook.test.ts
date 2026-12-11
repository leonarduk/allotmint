import { describe, expect, it } from 'vitest';

import {
  isShortfall,
  savingsOutlook,
  settledAmount,
  type CashflowRow,
} from '@/utils/pensionCashflow';

function rows(balances: number[], spending = 30000): CashflowRow[] {
  return balances.map(
    (balance, i) =>
      ({
        year: 2040 + i,
        spending,
        balance,
        savingsUsed: 0,
        pensionPot: 0,
        drawablePot: 0,
      }) as CashflowRow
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
          ({
            year: 2040 + i,
            spending: null,
            balance,
            savingsUsed: 0,
            pensionPot: 0,
            drawablePot: 0,
          }) as CashflowRow
      );
    expect(savingsOutlook(unknown([100, 0.4]))!.thin).toBe(true);
    expect(savingsOutlook(unknown([100, 0.6]))!.thin).toBe(false);
  });

  it('is not thin when the lowest balance equals the margin exactly', () => {
    expect(savingsOutlook(rows([50000, 3000]))!.thin).toBe(false);
  });
});

describe('savingsOutlook with pension pots (#12119)', () => {
  const row = (
    year: number,
    balance: number,
    drawablePot: number,
    locked = 0
  ) =>
    ({
      year,
      spending: 30000,
      balance,
      savingsUsed: 10000,
      drawablePot,
      pensionPot: drawablePot + locked,
    }) as CashflowRow;

  it('counts drawable pots towards the margin', () => {
    const o = savingsOutlook([row(2040, 5000, 400000), row(2041, 0, 300000)])!;
    expect(o.thin).toBe(false);
    expect(o.usedUpYear).toBe(2041);
    expect(o.lowestMoney).toEqual({
      year: 2041,
      savings: 0,
      pots: 300000,
      locked: 0,
    });
  });

  it('does not count pots that cannot be drawn yet', () => {
    const o = savingsOutlook([
      row(2040, 500, 0, 400000),
      row(2041, 20000, 400000),
    ])!;
    expect(o.thin).toBe(true);
    expect(o.lowestMoney.locked).toBe(400000);
  });

  it('does not call savings used up when they are refilled later', () => {
    const o = savingsOutlook([row(2040, 0, 400000), row(2041, 50000, 400000)])!;
    expect(o.usedUpYear).toBeNull();
  });

  it('dates savings used up from the stretch that lasts to the end', () => {
    const o = savingsOutlook([
      row(2040, 0, 400000),
      row(2041, 50000, 400000),
      row(2042, 0, 400000),
      row(2043, 0, 400000),
    ])!;
    expect(o.usedUpYear).toBe(2042);
  });

  it('is thin when savings and pots together are a sliver', () => {
    expect(savingsOutlook([row(2040, 0, 1000)])!.thin).toBe(true);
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

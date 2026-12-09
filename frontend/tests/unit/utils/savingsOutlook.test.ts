import { describe, expect, it } from 'vitest';

import { savingsOutlook, type CashflowRow } from '@/utils/pensionCashflow';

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
});

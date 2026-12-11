import { describe, expect, it } from 'vitest';

import {
  estateEstimate,
  INHERITANCE_TAX_RATE,
  INHERITANCE_TAX_RULES_YEAR,
  NIL_RATE_BAND_GBP,
  PENSIONS_IN_ESTATE_FROM_YEAR,
} from '@/utils/inheritanceTax';
import { TAX_RULES_TAX_YEAR } from '@/utils/taxRules.generated';

const row = (year: number, balance: number | null, pensionPot: number) => ({
  year,
  balance,
  pensionPot,
});

describe('estateEstimate (#12097)', () => {
  it('takes its allowances from the tax rules table', () => {
    expect(NIL_RATE_BAND_GBP).toBe(325_000);
    expect(INHERITANCE_TAX_RATE).toBe(0.4);
    expect(PENSIONS_IN_ESTATE_FROM_YEAR).toBe(2027);
    expect(INHERITANCE_TAX_RULES_YEAR).toBe(TAX_RULES_TAX_YEAR);
  });

  it('leaves the pension pots out before 2027', () => {
    expect(estateEstimate(row(2026, 400_000, 300_000), 1)).toEqual({
      year: 2026,
      pensions: 0,
      savings: 400_000,
      estate: 400_000,
      allowance: 325_000,
      tax: 30_000,
    });
  });

  it('counts the pension pots from 2027', () => {
    const estimate = estateEstimate(row(2027, 400_000, 300_000), 1);

    expect(estimate?.estate).toBe(700_000);
    expect(estimate?.tax).toBe(150_000);
  });

  it('gives a couple two nil-rate bands', () => {
    const estimate = estateEstimate(row(2027, 400_000, 300_000), 2);

    expect(estimate?.allowance).toBe(650_000);
    expect(estimate?.tax).toBeCloseTo(20_000, 6);
  });

  it('estimates no tax within the nil-rate band', () => {
    expect(estateEstimate(row(2030, 100_000, 200_000), 1)?.tax).toBe(0);
  });

  it('counts an overdrawn balance as no savings', () => {
    const estimate = estateEstimate(row(2030, -5_000, 10_000), 1);

    expect(estimate?.savings).toBe(0);
    expect(estimate?.estate).toBe(10_000);
  });

  it('states no estate while the savings balance is unknown', () => {
    expect(estateEstimate(row(2030, null, 10_000), 1)).toBeNull();
  });
});

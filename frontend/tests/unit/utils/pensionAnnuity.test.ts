import { describe, expect, it } from 'vitest';

import type { PensionAnnuity } from '@/api';
import { buildCashflowCsv, buildYearCsv } from '@/lib/pensionCashflowCsv';
import { annuityFactor, impliedRatePct } from '@/utils/pensionAnnuity';
import { buildCashflow, type CashflowPerson } from '@/utils/pensionCashflow';
import { DEFAULT_DRAWDOWN } from '@/utils/drawdown';

const ANNUITY: PensionAnnuity = {
  price_gbp: 150000,
  annual_income_gbp: 9000,
  start_age: 66,
  increase: 'none',
};

/** Retired at 65, born 1960, so 66 in 2026; no growth and no State Pension. */
function person(
  owner: string,
  annuity?: PensionAnnuity,
  pot = 400000,
  deathAge = 80
): CashflowPerson {
  return {
    owner,
    name: owner,
    contributionAnnual: 0,
    pensionMethod: 'net_pay',
    annuity,
    forecast: {
      dob: '1960-06-15',
      retirement_age: 65,
      current_age: 66,
      inflation_pct: 0,
      investment_growth_pct: 0,
      forecast: Array.from({ length: deathAge - 66 }, (_, i) => ({
        age: 66 + i,
        income: 0,
      })),
      projected_pot_gbp: pot,
      pension_pot_gbp: pot,
      earliest_retirement_age: null,
      retirement_income_breakdown: { defined_contribution_annual: pot / 20 },
    },
  };
}

describe('annuity in the cashflow', () => {
  it('takes tax-free cash and the price from the pot, then pays income', () => {
    const [first, second] = buildCashflow([person('a', ANNUITY)], 9000, 2026);
    expect(first.annuityPurchases).toEqual([
      { owner: 'a', price: 150000, annualAmount: 9000, taxFreeCash: 50000 },
    ]);
    expect(first.pensionPot).toBe(200000);
    expect(first.annuityIncome).toBe(9000);
    // Within the personal allowance, so no tax.
    expect(first.people[0].tax).toBe(0);
    expect(second.annuityPurchases).toBeUndefined();
    expect(second.annuityIncome).toBe(9000);
  });

  it('uses the personal allowance before any further draw', () => {
    const rows = buildCashflow(
      [person('a', { ...ANNUITY, annual_income_gbp: 12570 })],
      30000,
      2026,
      undefined,
      1_000_000,
      { drawdown: { ...DEFAULT_DRAWDOWN, order: 'allowance_first' } }
    );
    expect(rows[1].taxableDrawn).toBe(0);
    expect(rows[1].savingsUsed).toBeCloseTo(30000 - 12570, 2);
  });

  it('fills the basic-rate band only above the annuity', () => {
    const rows = buildCashflow(
      [person('a', { ...ANNUITY, annual_income_gbp: 20000 })],
      30000,
      2026,
      undefined,
      0,
      {
        drawdown: {
          ...DEFAULT_DRAWDOWN,
          taxFreeCash: 'staged',
          order: 'basic_rate_first',
          bandSurplus: 'save',
          basicRateLimit: 30000,
        },
      }
    );
    expect(rows[1].taxableDrawn).toBeCloseTo(10000, 0);
  });

  it('cuts the price and amount when the pot is too small', () => {
    const [first] = buildCashflow([person('a', ANNUITY, 100000)], 0, 2026);
    expect(first.annuityPurchases?.[0]).toMatchObject({
      price: 75000,
      annualAmount: 4500,
      taxFreeCash: 25000,
    });
    expect(first.pensionPot).toBe(0);
    expect(first.emptied).toEqual([]);
  });

  it('takes a chosen amount of tax-free cash, then taxes what it covered', () => {
    const rows = buildCashflow(
      [
        person('a', {
          ...ANNUITY,
          price_gbp: 60000,
          tax_free_cash_gbp: 40000,
        }),
      ],
      30000,
      2026
    );
    expect(rows[0].annuityPurchases?.[0]).toMatchObject({
      price: 60000,
      taxFreeCash: 40000,
    });
    // 120,000 of the pot went with that cash, 60,000 of it not annuitised, so
    // the next draws are wholly taxable.
    expect(rows[1].taxFreeDrawn).toBe(0);
    expect(rows[1].taxableDrawn).toBeGreaterThan(0);
  });

  it('draws the wholly taxable part first, until it is used up', () => {
    const annuity = { ...ANNUITY, price_gbp: 60000, tax_free_cash_gbp: 40000 };
    const rows = buildCashflow([person('a', annuity)], 30000, 2026);
    // 60,000 is wholly taxable: draws of 2,000, 25,357.50 and 25,357.50 use
    // all but 7,285 of it, so 25% tax-free resumes on the rest in 2030.
    expect(rows[1].taxableDrawn).toBeCloseTo(2000, 0);
    expect(rows[2].taxableDrawn).toBeCloseTo(25357.5, 0);
    expect(rows[3].taxableDrawn).toBeCloseTo(25357.5, 0);
    expect(rows[3].taxFreeDrawn).toBe(0);
    const drawn = rows[4].taxableDrawn + rows[4].taxFreeDrawn;
    expect(rows[4].taxFreeDrawn).toBeCloseTo((drawn - 7285) / 4, 0);
  });

  it('limits a chosen amount to 25% of the pot', () => {
    const [first] = buildCashflow(
      [person('a', { ...ANNUITY, tax_free_cash_gbp: 500000 })],
      0,
      2026
    );
    expect(first.annuityPurchases?.[0]).toMatchObject({
      taxFreeCash: 100000,
      price: 150000,
    });
  });

  it('can take no tax-free cash', () => {
    const [first] = buildCashflow(
      [person('a', { ...ANNUITY, tax_free_cash_gbp: 0 })],
      0,
      2026
    );
    expect(first.pensionPot).toBe(250000);
    expect(first.taxFreeDrawn).toBe(0);
  });

  it('brings staged cash forward when asked', () => {
    const [first] = buildCashflow(
      [person('a', { ...ANNUITY, tax_free_cash_gbp: 75000 })],
      0,
      2026,
      undefined,
      0,
      {
        drawdown: {
          ...DEFAULT_DRAWDOWN,
          taxFreeCash: 'staged',
          taxFreeYears: 4,
        },
      }
    );
    expect(first.taxFreeDrawn).toBe(100000);
    expect(first.pensionPot).toBe(150000);
  });

  it('buys nothing from an empty pot', () => {
    const rows = buildCashflow([person('a', ANNUITY, 0)], 0, 2026);
    expect(rows.some((row) => row.annuityPurchases)).toBe(false);
    expect(rows.some((row) => row.annuityIncome)).toBe(false);
  });

  it('leaves staged tax-free cash still to come in the pot', () => {
    const [first] = buildCashflow(
      [person('a', { ...ANNUITY, price_gbp: 1_000_000 })],
      0,
      2026,
      undefined,
      0,
      {
        drawdown: {
          ...DEFAULT_DRAWDOWN,
          taxFreeCash: 'staged',
          taxFreeYears: 4,
        },
      }
    );
    // 100,000 tax-free in four parts: one paid, three kept back.
    expect(first.annuityPurchases?.[0]).toMatchObject({
      price: 300000,
      taxFreeCash: 0,
    });
    expect(first.pensionPot).toBe(75000);
    expect(first.taxFreeDrawn).toBe(25000);
  });

  it('waits for the chosen age', () => {
    const rows = buildCashflow(
      [person('a', { ...ANNUITY, start_age: 68 })],
      0,
      2026
    );
    expect(rows.find((row) => row.annuityPurchases)?.year).toBe(2028);
    expect(rows[0].annuityIncome).toBeUndefined();
  });

  it('pays only the rest of a part year', () => {
    const [first] = buildCashflow(
      [person('a', ANNUITY)],
      0,
      2026,
      undefined,
      0,
      { today: new Date(2026, 6, 2) }
    );
    expect(first.annuityIncome).toBeCloseTo((9000 * 183) / 365, 2);
  });

  it("stops when its owner's plan ends, leaving nothing to the partner", () => {
    const rows = buildCashflow(
      [person('a', ANNUITY, 400000, 70), person('b', undefined, 0, 80)],
      0,
      2026
    );
    const at = (year: number) => rows.find((row) => row.year === year);
    expect(at(2029)?.annuityIncome).toBe(9000);
    expect(at(2030)?.annuityIncome).toBeUndefined();
  });

  it('changes nothing without an annuity', () => {
    const [first] = buildCashflow([person('a')], 9000, 2026);
    expect(first).not.toHaveProperty('annuityIncome');
    expect(buildCashflowCsv([first], [person('a')])).not.toContain('annuity');
  });

  it('adds the annuity to both CSV downloads', () => {
    const people = [person('a', ANNUITY)];
    const [first] = buildCashflow(people, 9000, 2026);
    const csv = buildCashflowCsv([first], people);
    expect(csv).toContain('"annuity_income","annuity_purchase"');
    expect(csv).toContain('"9000.00","150000.00"');
    const year = buildYearCsv(first);
    expect(year).toContain('"income","a","Annuity","9000.00"');
    expect(year).toContain('"Annuity purchase price","150000.00"');
  });
});

describe('annuity price basis', () => {
  const after10 = (annuity: Partial<PensionAnnuity>, inflation: number) =>
    annuityFactor({ ...ANNUITY, ...annuity }, inflation, 10);

  it("shrinks a level annuity in today's money and holds a linked one", () => {
    expect(after10({}, 2)).toBeCloseTo(1.02 ** -10, 10);
    expect(after10({ increase: 'inflation' }, 2)).toBe(1);
    expect(after10({ increase: 'fixed', increase_pct: 3 }, 2)).toBeCloseTo(
      (1.03 / 1.02) ** 10,
      10
    );
  });

  it('treats a fixed increase with no percentage as level', () => {
    expect(after10({ increase: 'fixed' }, 2)).toBe(after10({}, 2));
  });

  it('leaves a level annuity flat in a nominal forecast', () => {
    expect(after10({}, 0)).toBe(1);
  });

  it('states the implied rate as amount over price', () => {
    expect(impliedRatePct(ANNUITY)).toBeCloseTo(6, 10);
  });
});

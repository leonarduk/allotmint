import { describe, expect, it } from 'vitest';
import type { PensionOtherIncome } from '@/api';
import { buildCashflow, type CashflowPerson } from '@/utils/pensionCashflow';
import { withPartTimeWork } from '@/utils/pensionWhatIf';
import { planHasCashflow } from '@/utils/savedPlan';
import { buildCashflowCsv, buildYearCsv } from '@/lib/pensionCashflowCsv';

const person = (
  otherIncome?: PensionOtherIncome[],
  overrides: Partial<CashflowPerson['forecast']> = {}
): CashflowPerson => ({
  owner: 'alex',
  name: 'Alex',
  forecast: {
    dob: '1966-06-15',
    retirement_age: 60,
    state_pension_age: 67,
    projected_pot_gbp: 0,
    forecast: Array.from({ length: 20 }, (_, i) => ({
      age: 60 + i,
      income: 0,
    })),
    ...overrides,
  } as CashflowPerson['forecast'],
  contributionAnnual: 0,
  pensionMethod: 'net_pay',
  otherIncome,
});

const line = (
  type: PensionOtherIncome['type'],
  extra: Partial<PensionOtherIncome> = {}
): PensionOtherIncome => ({ label: 'Job', amount: 20_000, type, ...extra });

const rowsFor = (item: PensionOtherIncome) =>
  buildCashflow([person([item])], 20_000, 2026);

const incomeTax = 0.2 * (20_000 - 12_570);
const insurance = 0.08 * (20_000 - 12_570);

describe('other income in the cashflow', () => {
  it('is taxed according to its type', () => {
    expect(rowsFor(line('taxable'))[0].total).toBeCloseTo(20_000 - incomeTax);
    expect(rowsFor(line('earnings'))[0].total).toBeCloseTo(
      20_000 - incomeTax - insurance
    );
    expect(rowsFor(line('tax_free'))[0].total).toBeCloseTo(20_000);
  });

  it('pays no National Insurance from State Pension age', () => {
    const row = rowsFor(line('earnings')).find((r) => r.year === 2033)!;
    expect(row.total).toBeCloseTo(20_000 - incomeTax);
  });

  it('pays National Insurance on a second job while still working', () => {
    const working = (items?: PensionOtherIncome[]) => ({
      ...person(items, { retirement_age: 65 }),
      salaryGross: 30_000,
    });
    const net = (items?: PensionOtherIncome[]) =>
      buildCashflow([working(items)], 20_000, 2026)[0].total;
    expect(net([line('earnings')]) - net()).toBeCloseTo(
      20_000 - 0.2 * 20_000 - insurance
    );
  });

  it('counts an empty list as no income', () => {
    const empty = planHasCashflow(
      { other_income: [] },
      {},
      { total: 0 } as never,
      [person([])]
    );
    expect(empty).toBe(false);
  });

  it('lowers the allowance in the year of the first taxable withdrawal', () => {
    const items = [line('earnings', { contribution_annual: 15_000 })];
    const paid = (spending: number) =>
      buildCashflow(
        [person(items, { projected_pot_gbp: 100_000 })],
        spending,
        2026
      )[0].potContributions;
    expect(paid(40_000)).toBeCloseTo(10_000);
    // With nothing to draw for, the full annual allowance still applies.
    expect(paid(0)).toBeCloseTo(15_000);
  });

  it('counts only between its start and end years', () => {
    const rows = rowsFor(
      line('tax_free', { start_year: 2027, end_year: 2028 })
    );
    expect(rows.slice(0, 4).map((row) => row.otherIncome ?? 0)).toEqual([
      0, 20_000, 20_000, 0,
    ]);
  });

  it('changes nothing when there is none', () => {
    expect(buildCashflow([person([])], 20_000, 2026)).toEqual(
      buildCashflow([person()], 20_000, 2026)
    );
  });

  it('limits contributions once taxable pension money has been drawn', () => {
    const job = line('earnings', {
      amount: 20_000,
      contribution_annual: 8_000,
      employer_contribution_annual: 8_000,
    });
    const rows = buildCashflow(
      [person([job], { projected_pot_gbp: 100_000 })],
      40_000,
      2026
    );
    // Drawn from the first year, so the lower limit applies at once.
    expect(rows[0].potContributions).toBeCloseTo(10_000);
    expect(rows[1].potContributions).toBeCloseTo(10_000);
  });

  it('keeps both CSV files reconciled', () => {
    const rows = rowsFor(line('earnings', { contribution_annual: 2_000 }));
    expect(buildCashflowCsv(rows, [person()])).toContain(
      '"other_income","pension_paid_in"'
    );
    const year = buildYearCsv(rows[0]);
    expect(year).toContain('"Other income - Job","20000.00"');
    expect(year).toContain('Paid into pension from earnings');
    expect(year).not.toContain('Rounding');
  });
});

describe('part-time work what-if', () => {
  it('adds earnings from the retirement year for the years asked', () => {
    const plan = [person(undefined, { retirement_age: 62 })];
    const [changed] = withPartTimeWork(
      plan,
      0,
      { label: 'Part-time work', amount: 12_000, years: 3 },
      new Date(2026, 0, 1)
    );
    expect(changed.otherIncome).toEqual([
      {
        label: 'Part-time work',
        amount: 12_000,
        type: 'earnings',
        start_year: 2028,
        end_year: 2030,
      },
    ]);
    expect(plan[0].otherIncome).toBeUndefined();
  });
});

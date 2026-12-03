import { describe, expect, it } from 'vitest';

import {
  buildCashflow,
  incomeMilestones,
  type CashflowPerson,
} from '@/utils/pensionCashflow';

function person(
  owner: string,
  birth: number,
  retirementAge: number,
  deathAge: number,
  drawdown: number
): CashflowPerson {
  const currentAge = 2026 - birth;
  return {
    owner,
    name: owner,
    contributionAnnual: 0,
    pensionMethod: 'net_pay',
    forecast: {
      dob: `${birth}-06-15`,
      retirement_age: retirementAge,
      current_age: currentAge,
      // State pension of £10,000 from 67, as the API's series reports it.
      forecast: Array.from({ length: deathAge - currentAge }, (_, i) => ({
        age: currentAge + i,
        income: currentAge + i >= 67 ? 10000 : 0,
      })),
      projected_pot_gbp: drawdown * 20,
      pension_pot_gbp: 0,
      earliest_retirement_age: null,
      retirement_income_breakdown: { defined_contribution_annual: drawdown },
    },
  };
}

describe('buildCashflow', () => {
  // a retires in 2036 (age 60), b in 2045 (age 65).
  const rows = buildCashflow(
    [person('a', 1976, 60, 90, 5000), person('b', 1980, 65, 95, 8000)],
    30000,
    2026
  );
  const row = (year: number) => rows.find((r) => r.year === year)!;

  it('runs from the current year to the end of the longest plan', () => {
    expect(rows[0].year).toBe(2026);
    expect(rows[rows.length - 1].year).toBe(2074);
  });

  it('gives no gap while one of them is still working', () => {
    expect(row(2036).people.map((p) => p.status)).toEqual([
      'retired',
      'working',
    ]);
    expect(row(2036).total).toBe(5000);
    expect(row(2036).gap).toBeNull();
  });

  it('adds pot drawdown and state pension for both once retired', () => {
    expect(row(2047).total).toBe(5000 + 10000 + 8000 + 10000);
    expect(row(2047).gap).toBe(3000);
  });

  it("drops a person's income after their plan ends", () => {
    expect(row(2066).people[0].status).toBe('ended');
    expect(row(2066).total).toBe(18000);
    expect(row(2066).gap).toBe(-12000);
  });

  it("keeps to the forecast timeline before this year's birthday", () => {
    // Born in December 1966 and still 59: the API's series starts at 59.
    const late = person('d', 1967, 67, 90, 1000);
    late.forecast.dob = '1966-12-20';
    const rows = buildCashflow([late], 0, 2026);
    const retired = rows.find((r) => r.people[0].status === 'retired')!;
    expect(retired.year).toBe(2034);
    expect(retired.people[0].age).toBe(67);
    expect(rows[rows.length - 1].year).toBe(2056);
  });

  it('starts at the current year when someone has already retired', () => {
    const [first] = buildCashflow([person('c', 1960, 60, 90, 1000)], 0, 2026);
    expect(first.year).toBe(2026);
  });
});

describe('incomeMilestones', () => {
  it('marks each year the combined income changes once both are retired', () => {
    const rows = buildCashflow(
      [person('a', 1976, 60, 90, 5000), person('b', 1980, 65, 95, 8000)],
      30000,
      2026
    );
    // Both retired from 2045, after a's State Pension; b's starts in 2047.
    expect(incomeMilestones(rows).map((r) => [r.year, r.total])).toEqual([
      [2045, 23000],
      [2047, 33000],
    ]);
  });
});

describe('salary, expenses and lump sums', () => {
  // Retires in 2028 (age 52 of a 1976 birth).
  const worker: CashflowPerson = {
    ...person('a', 1976, 52, 55, 5000),
    salaryGross: 40000,
    lumpSums: [{ year: 2027, amount: 10000, label: 'inheritance' }],
  };
  const rows = buildCashflow([worker], 12000, 2026, 2000);

  it('pays salary and current expenses until retirement', () => {
    // £40,000 less £5,486 income tax and £2,194.40 National Insurance.
    expect(rows[0].total).toBeCloseTo(32319.6);
    expect(rows[0].net).toBeCloseTo(8319.6);
    expect(rows[0].spending).toBe(24000);
    expect(rows[2]).toMatchObject({ total: 5000, spending: 12000, net: -7000 });
  });

  it('starts the balance from existing savings', () => {
    const [first] = buildCashflow([worker], 12000, 2026, 2000, 100000);
    expect(first.balance).toBeCloseTo(108319.6);
  });

  it('adds lump sums and keeps a running balance', () => {
    expect(rows.map((r) => Math.round(r.balance))).toEqual([
      8320, 26639, 19639, 12639, 5639,
    ]);
  });

  it('stops National Insurance at State Pension age', () => {
    const late = { ...worker, forecast: { ...worker.forecast } };
    late.forecast.state_pension_age = 50;
    expect(buildCashflow([late], 12000, 2026, 2000)[0].total).toBeCloseTo(
      34514
    );
  });

  it('counts the household spending once, however many people share it', () => {
    const [first] = buildCashflow(
      [worker, { ...worker, owner: 'b' }],
      12000,
      2026,
      2000
    );
    expect(first.spending).toBe(24000);
  });

  it('leaves working years open when salary or expenses are missing', () => {
    const [first, second] = buildCashflow(
      [{ ...worker, salaryGross: undefined }],
      12000,
      2026,
      2000
    );
    expect(first.net).toBeNull();
    expect(second.balance).toBe(10000);
    expect(buildCashflow([worker], 12000, 2026)[0].spending).toBeNull();
  });
});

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

  it('runs from the first retirement to the end of the longest plan', () => {
    expect(rows[0].year).toBe(2036);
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
    expect(rows[0].year).toBe(2034);
    expect(rows[0].people[0].age).toBe(67);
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

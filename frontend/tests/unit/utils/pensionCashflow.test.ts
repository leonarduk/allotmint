import { describe, expect, it } from 'vitest';

import {
  buildCashflow,
  incomeMilestones,
  type CashflowPerson,
} from '@/utils/pensionCashflow';
import { LUMP_SUM_ALLOWANCE, netRetirementIncome } from '@/utils/pensionPots';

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
    // No current expenses are given, so there is nothing to compare with.
    expect(row(2036).gap).toBeNull();
  });

  it('adds pot drawdown and state pension for both, after income tax', () => {
    // a: £10,000 State Pension and £3,750 of the £5,000 draw are taxable,
    // £1,180 over the allowance; b: £16,000 taxable, £3,430 over.
    expect(row(2047).people.map((p) => p.tax)).toEqual([236, 686]);
    expect(row(2047).total).toBe(33000 - 922);
    expect(row(2047).gap).toBe(2078);
  });

  it("stops a person's pensions after their plan ends", () => {
    expect(row(2066).people[0].status).toBe('ended');
    expect(row(2066).people[0].income).toBe(0);
    // b's own pot paid its twentieth and last full year in 2064.
    expect(row(2066).total).toBe(10000);
    expect(row(2066).survivor).toBe(true);
    expect(row(2066).spending).toBe(20000);
    expect(row(2066).gap).toBe(-10000);
  });

  it("keeps to the forecast timeline before this year's birthday", () => {
    // Born in December 1966 and still 59: 2026's row is the age they turn, so
    // the retirement row is the year of the retirement date (#11568).
    const late = person('d', 1967, 67, 90, 1000);
    late.forecast.dob = '1966-12-20';
    const rows = buildCashflow([late], 0, 2026);
    const retired = rows.find((r) => r.people[0].status === 'retired')!;
    expect(retired.year).toBe(2033);
    expect(retired.people[0].age).toBe(67);
    expect(rows[rows.length - 1].year).toBe(2055);
  });

  it('starts at the current year when someone has already retired', () => {
    const [first] = buildCashflow([person('c', 1960, 60, 90, 1000)], 0, 2026);
    expect(first.year).toBe(2026);
  });

  it('counts only the rest of the current year for the savings balance', () => {
    // Built on 4 December 2026: 28 of the year's 365 days are still to come.
    const worker = { ...person('w', 1976, 60, 90, 0), salaryGross: 40000 };
    const full = buildCashflow([worker], 12000, 2026, 2000, 100000);
    const december = buildCashflow([worker], 12000, 2026, 2000, 100000, {
      today: new Date(2026, 11, 4),
    });
    const share = 28 / 365;
    expect(december[0].total).toBeCloseTo(full[0].total * share);
    expect(december[0].spending).toBeCloseTo(full[0].spending! * share);
    expect(december[0].balance).toBeCloseTo(100000 + full[0].net! * share);
    expect(december[0].net).toBeCloseTo(full[0].net! * share);
    // Later years are whole calendar years again.
    expect(december[1].total).toBeCloseTo(full[1].total);
  });

  it('taxes the part of the current year at the whole year rate', () => {
    // Born 1956 and retired: £10,000 State Pension and a £5,000 draw in 2026,
    // so the part year keeps the same tax rate (#11568).
    const full = buildCashflow([person('r', 1956, 60, 90, 5000)], 0, 2026);
    const part = buildCashflow([person('r', 1956, 60, 90, 5000)], 0, 2026, undefined, 0, {
      today: new Date(2026, 11, 4),
    });
    const share = 28 / 365;
    expect(full[0].people[0].tax).toBeGreaterThan(0);
    expect(part[0].people[0].tax).toBeCloseTo(full[0].people[0].tax * share);
    expect(part[0].people[0].income).toBeCloseTo(full[0].people[0].income * share);
  });

  it('starts the State Pension in the year of its legislated date', () => {
    // Born 6 April 1960: State Pension age is 66 years 1 month, so 6 May 2026,
    // and 2026 pays from then to the end of the year (#11571).
    const early = person('s', 1960, 66, 70, 0);
    early.forecast.dob = '1960-04-06';
    early.forecast.state_pension_age = 66;
    early.forecast.state_pension_annual = 12000;
    early.forecast.state_pension_date = '2026-05-06';
    const [first] = buildCashflow([early], 0, 2026);
    expect(first.people[0].income).toBeCloseTo((12000 * 240) / 365, 0);
  });
});

describe('incomeMilestones', () => {
  const rows = buildCashflow(
    [person('a', 1976, 60, 90, 5000), person('b', 1980, 65, 95, 8000)],
    30000,
    2026
  );
  const years = incomeMilestones(rows).map((r) => r.year);

  it('starts when the first of them retires', () => {
    expect(years.slice(0, 4)).toEqual([2036, 2043, 2045, 2047]);
  });

  it('keeps going after the first plan ends', () => {
    // a's plan ends in 2066; b's pot has been empty since 2065.
    expect(years).toContain(2066);
    expect(years[years.length - 1]).toBe(2066);
  });
});

describe('running the pot down', () => {
  const retiree = (growth: number, inflation = 0) => {
    const p = person('r', 1966, 60, 93, 50000);
    p.forecast.forecast = p.forecast.forecast.map((e) => ({ ...e, income: 0 }));
    p.forecast.investment_growth_pct = growth;
    p.forecast.inflation_pct = inflation;
    return p;
  };

  it('pays a £1,000,000 pot at £50,000 for 29 full years at 3%', () => {
    const rows = buildCashflow([retiree(3)], 40000, 2026);
    const full = rows.filter(
      (r) => r.people[0].income + r.people[0].tax >= 49999
    );
    expect(full).toHaveLength(29);
    const emptied = rows.filter((r) => r.emptied.length);
    expect(emptied.map((r) => [r.year, r.emptied])).toEqual([[2055, ['r']]]);
    expect(rows[rows.length - 1].total).toBe(0);
    expect(rows[rows.length - 1].people[0].potEmpty).toBe(true);
  });

  it('grows what is left only by growth above inflation', () => {
    const rows = buildCashflow([retiree(5, 5)], 40000, 2026);
    expect(rows.find((r) => r.emptied.length)?.year).toBe(2046);
  });

  it('does not pay again from a pot once it has emptied', () => {
    // A small pot that cannot cover its yearly draw, with growth to spare.
    const small = retiree(10);
    small.forecast.projected_pot_gbp = 20_000;
    small.forecast.retirement_income_breakdown = {
      defined_contribution_annual: 50_000,
    };
    const rows = buildCashflow([small], 0, 2026);
    const emptied = rows.find((r) => r.emptied.length)!;
    const later = rows.filter((r) => r.year > emptied.year);
    expect(later.length).toBeGreaterThan(0);
    expect(later.every((r) => r.total === 0)).toBe(true);
    expect(later.every((r) => r.people[0].potEmpty)).toBe(true);
    expect(later.every((r) => r.emptied.length === 0)).toBe(true);
  });

  it('flags a savings balance that goes below zero', () => {
    const rows = buildCashflow([retiree(0)], 60000, 2026);
    expect(rows[0].balance).toBeLessThan(0);
  });

  it('stops tax-free draws at the lump sum allowance', () => {
    // 25% of £400,000 is £100,000: two full years and £68,275 of the third.
    const rich = retiree(0);
    rich.forecast.projected_pot_gbp = 8_000_000;
    rich.forecast.retirement_income_breakdown = {
      defined_contribution_annual: 400000,
    };
    const [first, , third, fourth] = buildCashflow([rich], 0, 2026);
    expect(third.people[0].tax - first.people[0].tax).toBeCloseTo(
      (100000 - 68275) * 0.45
    );
    expect(fourth.people[0].tax - first.people[0].tax).toBeCloseTo(45000);
  });
});

describe('survivor', () => {
  // Plans end at 70 (first) or 90; both retired at 60 today.
  const couple = (firstEnds: number) => [
    person('a', 1966, 60, firstEnds, 20000),
    person('b', 1966, 60, 90, 10000),
  ];

  it('passes the pot on, with two thirds of the spending', () => {
    const rows = buildCashflow(couple(70), 30000, 2026);
    const after = rows.find((r) => r.year === 2036)!;
    // In the transfer year the deceased draws nothing: their pensions and
    // pot are b's, and only b's income counts.
    expect(after.people[0].income).toBe(0);
    expect(after.people[0].tax).toBe(0);
    expect(after.people[1].income + after.people[1].tax).toBe(
      10000 + 10000 + 20000
    );
    expect(after.spending).toBe(20000);
    // Under 75 at the end of the plan: the inherited draw is untaxed.
    expect(after.people[1].tax).toBe(986);
  });

  it('taxes an inherited draw when the plan ended at 75 or over', () => {
    const rows = buildCashflow(couple(80), 30000, 2026);
    const after = rows.find((r) => r.year === 2046)!;
    // a's pot paid its last twentieth in 2045; only b's State Pension is left.
    expect(after.people[1].income).toBe(10000);
    const early = person('a', 1966, 60, 76, 20000);
    const taxed = buildCashflow([early, couple(80)[1]], 30000, 2026);
    const year = taxed.find((r) => r.year === 2042)!;
    // £10,000 State Pension, £7,500 of b's draw and all £20,000 inherited.
    expect(year.people[1].tax).toBeCloseTo((37500 - 12570) * 0.2);
  });

  it('keeps a single person at full spending', () => {
    const rows = buildCashflow([couple(70)[0]], 30000, 2026);
    expect(rows.every((r) => !r.survivor && r.spending === 30000)).toBe(true);
  });
});

describe('income tax on pensions', () => {
  it("takes tax off an invented retiree's pot and State Pension", () => {
    // £50,000 from the pot plus £12,548 State Pension against £55,000.
    const p = person('r', 1956, 60, 90, 50000);
    p.forecast.forecast = p.forecast.forecast.map((e) => ({
      ...e,
      income: 12548,
    }));
    const [first] = buildCashflow([p], 55000, 2026);
    expect(first.total).toBeCloseTo(55052.4, 0);
    expect(first.gap).toBeCloseTo(52.4, 0);
    expect(
      netRetirementIncome({
        state_pension_annual: 12548,
        defined_contribution_annual: 50000,
      })
    ).toBeCloseTo(first.total);
  });

  it('caps the pot draw at what the pot holds, as the cashflow does', () => {
    const p = person('r', 1966, 60, 93, 50000);
    p.forecast.forecast = p.forecast.forecast.map((e) => ({ ...e, income: 0 }));
    p.forecast.projected_pot_gbp = 20_000;
    const [first] = buildCashflow([p], 0, 2026);
    expect(first.total).toBeCloseTo(20_000 - (20_000 - 5_000 - 12_570) * 0.2);
    expect(
      netRetirementIncome(
        p.forecast.retirement_income_breakdown!,
        p.forecast.projected_pot_gbp
      )
    ).toBeCloseTo(first.total);
  });

  it('counts tax-free cash already taken against the lump sum allowance', () => {
    const breakdown = {
      state_pension_annual: 0,
      defined_contribution_annual: 50_000,
    };
    const fresh = netRetirementIncome(breakdown);
    const exhausted = netRetirementIncome(
      breakdown,
      Infinity,
      LUMP_SUM_ALLOWANCE
    );
    // £12,500 was tax-free before; with the allowance used, all £50,000 is taxed.
    expect(fresh - exhausted).toBeCloseTo(12_500 * 0.2);
  });

  it('taxes a pension received alongside salary on top of the salary', () => {
    const p = person('w', 1958, 75, 90, 0);
    p.salaryGross = 40000;
    p.forecast.state_pension_age = 66;
    const [first] = buildCashflow([p], 0, 2026, 1000);
    // £40,000 pay: £5,486 of tax. The £10,000 State Pension is taxed on top,
    // still within the basic rate band: £2,000, so £7,486 in all.
    expect(first.people[0].tax).toBeCloseTo(2000);
    expect(first.total).toBeCloseTo(40000 - 5486 + 10000 - 2000);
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

  it('gives no savings balance from the first year it cannot work out', () => {
    const rows = buildCashflow(
      [{ ...worker, salaryGross: undefined }],
      12000,
      2026,
      2000,
      500
    );
    expect(rows[0].net).toBeNull();
    // The 2027 lump sum and the later known years do not revive it.
    expect(rows.map((r) => r.balance)).toEqual([null, null, null, null, null]);
    expect(rows[2].net).toBe(-7000);
    expect(buildCashflow([worker], 12000, 2026)[0].spending).toBeNull();
  });
});

describe('buildCashflow with a budget', () => {
  // a retires in 2036 (age 60).
  const people = [person('a', 1976, 60, 90, 5000)];
  const budget = {
    expense_items: [
      {
        label: 'Mortgage',
        amount: 900,
        frequency: 'monthly' as const,
        end_year: 2030,
      },
      { label: 'Food', amount: 500, frequency: 'monthly' as const },
    ],
  };
  const rows = buildCashflow(people, 30000, 2026, budget);
  const row = (year: number) => rows.find((r) => r.year === year)!;

  it('sums the running budget lines while anyone is working', () => {
    expect(row(2026).spending).toBe((900 + 500) * 12);
  });

  // #11569: a line that ends in 2030 stops counting from the next year, so
  // the savings balance is not short by a payment that has finished.
  it('leaves out a line once the year it ends has passed', () => {
    expect(row(2030).spending).toBe((900 + 500) * 12);
    expect(row(2031).spending).toBe(500 * 12);
  });
});

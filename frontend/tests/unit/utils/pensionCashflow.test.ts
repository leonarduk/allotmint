import { describe, expect, it } from 'vitest';

import {
  buildCashflow,
  incomeMilestones,
  retirementYearIncome,
  savingsCovered,
  type CashflowPerson,
} from '@/utils/pensionCashflow';
import { LUMP_SUM_ALLOWANCE, netRetirementIncome } from '@/utils/pensionPots';
import { DEFAULT_DRAWDOWN, type Drawdown } from '@/utils/drawdown';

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

  it("reports the pension pot left after each year's draw", () => {
    const single = buildCashflow(
      [person('a', 1976, 60, 90, 5000)],
      30000,
      2026
    );
    expect(single[0].pensionPot).toBe(100000);
    const retired = single.find((entry) => entry.year === 2036)!;
    expect(retired.pensionPot).toBeLessThan(single[0].pensionPot);
  });

  it('does not draw a pot before the pension access age', () => {
    const early = person('early', 1976, 55, 90, 5000);
    early.forecast.pension_access_age = 57;
    early.forecast.investment_growth_pct = 5;
    const cashflow = buildCashflow([early], 40000, 2031);
    const at = (year: number) =>
      cashflow.find((entry) => entry.year === year)!;
    // Retired at 55, but the pot is locked until 57: those years show no
    // income from it and the pot keeps growing instead of being spent.
    expect(at(2032).people[0].status).toBe('retired');
    expect(at(2032).people[0].income).toBeCloseTo(0, 0);
    expect(at(2032).pensionPot).toBeGreaterThan(at(2031).pensionPot);
    // From 57 the pot can cover the spending gap, so it starts to fall.
    expect(at(2033).people[0].income).toBeGreaterThan(0);
    expect(at(2033).pensionPot).toBeLessThan(at(2032).pensionPot);
  });

  it("offsets one person's defined benefit surplus before drawing the other pot", () => {
    const db = person('a', 1966, 60, 90, 0);
    db.forecast.forecast = db.forecast.forecast.map((entry) => ({
      ...entry,
      income: 40000,
    }));
    const pot = person('b', 1966, 60, 90, 5000);
    pot.forecast.forecast = pot.forecast.forecast.map((entry) => ({
      ...entry,
      income: 0,
    }));
    const [first] = buildCashflow([db, pot], 30000, 2026);
    // The DB income covers spending after tax, so the other person's pot is
    // left untouched and the surplus correctly raises savings.
    expect(first.total).toBeGreaterThan(30000);
    expect(first.net).toBeGreaterThan(0);
    expect(first.pensionPot).toBeCloseTo(100000, 0);
    expect(first.pensionPots).toEqual([
      { owner: 'a', balance: 0 },
      { owner: 'b', balance: 100000 },
    ]);
  });

  it('does not grow a working pot that is already projected to retirement', () => {
    const worker = { ...person('worker', 1976, 60, 90, 5000), salaryGross: 40000 };
    worker.forecast.investment_growth_pct = 5;
    const beforeRetirement = buildCashflow([worker], 12000, 2026, 2000).find(
      (row) => row.year === 2035
    )!;
    expect(beforeRetirement.pensionPot).toBeCloseTo(100000, 0);
  });

  it("does not allocate a shortfall to a working person's pot", () => {
    const retiree = person('a', 1966, 60, 90, 0);
    retiree.forecast.projected_pot_gbp = 20000;
    const worker = { ...person('b', 1976, 70, 90, 50000), salaryGross: 10000 };
    const [first] = buildCashflow([retiree, worker], 30000, 2026, 3000);
    // The retired person can draw their own £20,000; the working pot is locked
    // until that person retires and must not dilute the allocation.
    expect(first.people[0].income).toBeGreaterThan(15000);
    expect(first.pensionPot).toBeCloseTo(1000000, 0);
  });

  it('uses a split row when only one half of the split is present', () => {
    const dbOnly = person('db', 1966, 60, 90, 0);
    dbOnly.forecast.state_pension_annual = 12000;
    dbOnly.forecast.state_pension_age = 60;
    dbOnly.forecast.forecast = dbOnly.forecast.forecast.map((entry) =>
      entry.age >= 60
        ? {
            age: entry.age,
            income: 5000,
            defined_benefit_income: 5000,
          }
        : entry
    );
    const rows = buildCashflow([dbOnly], 0, 2026);
    // The missing State Pension half means no State Pension in this row, not
    // a reason to fall back to the whole `income` and add 12,000 again.
    expect(rows[0].people[0].income).toBeCloseTo(5000, 0);
  });

  it("starts each owner's State Pension at their own age and pro-rates the first year", () => {
    const withState = (
      owner: string,
      birth: number,
      stateAge: number,
      stateDate: string
    ) => {
      const retiree = person(owner, birth, 60, 95, 0);
      retiree.forecast.state_pension_annual = 12548;
      retiree.forecast.state_pension_age = stateAge;
      retiree.forecast.state_pension_date = stateDate;
      retiree.forecast.forecast = retiree.forecast.forecast.map((entry) => ({
        ...entry,
        income: entry.age >= stateAge ? 12548 : 0,
        state_pension_income: entry.age >= stateAge ? 12548 : 0,
        defined_benefit_income: 0,
      }));
      return retiree;
    };
    const rows = buildCashflow(
      [withState('steve', 1975, 67, '2042-03-31'), withState('lucy', 1979, 68, '2047-02-01')],
      0,
      2026
    );

    const steveStart = rows.find((row) => row.year === 2042)!;
    expect(steveStart.people[0].income).toBeCloseTo(12548, 0);
    expect(steveStart.people[1].income).toBe(0);

    const lucyStart = rows.find((row) => row.year === 2047)!;
    expect(lucyStart.people[0].income).toBeCloseTo(12548, 0);
    expect(lucyStart.people[1].income).toBeCloseTo(12548, 0);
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

  it("funds each retired person's spending shortfall after income tax", () => {
    // The household's £30,000 target is met from two £10,000 State
    // Pensions and the remaining £10,000 drawn from the pots. The split
    // between the two pots is by remaining balance, so their tax differs.
    expect(row(2047).total).toBeCloseTo(30000, 0);
    expect(row(2047).gap).toBeCloseTo(0, 0);
    expect(row(2047).people.reduce((sum, p) => sum + p.tax, 0)).toBeCloseTo(
      678,
      0
    );
  });

  it("stops a person's pensions after their plan ends", () => {
    expect(row(2066).people[0].status).toBe('ended');
    expect(row(2066).people[0].income).toBe(0);
    // The pots are exhausted by then, so only b's State Pension is left.
    expect(row(2066).total).toBeCloseTo(10000, 0);
    expect(row(2066).survivor).toBe(true);
    expect(row(2066).spending).toBe(20000);
    expect(row(2066).gap).toBeCloseTo(-10000, 0);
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
    const full = buildCashflow([person('r', 1956, 60, 90, 5000)], 15000, 2026);
    const part = buildCashflow(
      [person('r', 1956, 60, 90, 5000)],
      15000,
      2026,
      undefined,
      0,
      {
        today: new Date(2026, 11, 4),
      }
    );
    const share = 28 / 365;
    expect(full[0].people[0].tax).toBeGreaterThan(0);
    expect(part[0].people[0].tax).toBeCloseTo(full[0].people[0].tax * share);
    expect(part[0].people[0].income).toBeCloseTo(
      full[0].people[0].income * share
    );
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
    expect(years.slice(0, 4)).toEqual([2036, 2043, 2045, 2063]);
  });

  it('keeps going after the first plan ends', () => {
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

  it('funds the spending target and leaves the rest of the pot invested', () => {
    const rows = buildCashflow([retiree(3)], 40000, 2026);
    expect(rows[0].total).toBeCloseTo(40000, 0);
    expect(rows[0].pensionPot).toBeLessThan(1_000_000);
    expect(rows.every((r) => r.emptied.length === 0)).toBe(true);
  });

  it('keeps the remaining pot flat when growth matches inflation', () => {
    const rows = buildCashflow([retiree(5, 5)], 0, 2026);
    expect(rows[1].pensionPot).toBeCloseTo(rows[0].pensionPot);
    expect(rows.some((r) => r.emptied.length)).toBe(false);
  });

  it('does not pay again from a pot once it has emptied', () => {
    // A small pot that cannot cover the spending target, with growth to spare.
    const small = retiree(10);
    small.forecast.projected_pot_gbp = 20_000;
    small.forecast.retirement_income_breakdown = {
      defined_contribution_annual: 50_000,
    };
    const rows = buildCashflow([small], 50000, 2026);
    const emptied = rows.find((r) => r.emptied.length)!;
    const later = rows.filter((r) => r.year > emptied.year);
    expect(later.length).toBeGreaterThan(0);
    expect(later.every((r) => r.total === 0)).toBe(true);
    expect(later.every((r) => r.people[0].potEmpty)).toBe(true);
    expect(later.every((r) => r.emptied.length === 0)).toBe(true);
  });

  it('flags a savings balance that goes below zero', () => {
    const small = retiree(0);
    small.forecast.projected_pot_gbp = 20_000;
    const rows = buildCashflow([small], 60000, 2026);
    expect(rows[0].balance).toBeLessThan(0);
  });

  it('stops tax-free draws at the lump sum allowance', () => {
    const rich = retiree(0);
    rich.forecast.projected_pot_gbp = 8_000_000;
    rich.forecast.retirement_income_breakdown = {
      defined_contribution_annual: 400000,
    };
    const [first, , third, fourth] = buildCashflow([rich], 400000, 2026);
    // The allowance is spent by the second draw, so the third and fourth draws
    // are both entirely taxable and cost exactly the same tax.
    expect(third.people[0].tax).toBeGreaterThan(first.people[0].tax);
    expect(fourth.people[0].tax - third.people[0].tax).toBe(0);
    // With no allowance left, the whole gross draw is taxed: no personal
    // allowance above £125,140, 20% on the first £37,700, 40% to £125,140 and
    // 45% on the rest. That pins the rate and thresholds, not just the delta.
    // `total` is the net spend (the draw is grossed up to cover the tax).
    expect(fourth.total).toBeCloseTo(400_000, 0);
    const gross = fourth.people[0].tax + fourth.total;
    const expectedTax =
      0.2 * 37_700 + 0.4 * (125_140 - 37_700) + 0.45 * (gross - 125_140);
    expect(fourth.people[0].tax).toBeCloseTo(expectedTax, 2);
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
    expect(after.people[1].income).toBeCloseTo(20000, 0);
    expect(after.spending).toBe(20000);
    // Under 75 at the end of the plan: the inherited draw is untaxed, and
    // £10,000 State Pension is below the personal allowance.
    expect(after.people[1].tax).toBe(0);
  });

  it('taxes an inherited draw when the plan ended at 75 or over', () => {
    const rows = buildCashflow(couple(80), 30000, 2026);
    const after = rows.find((r) => r.year === 2046)!;
    expect(after.people[1].income).toBeCloseTo(20000, 0);
    const early = person('a', 1966, 60, 76, 20000);
    const taxed = buildCashflow([early, couple(80)[1]], 30000, 2026);
    const year = taxed.find((r) => r.year === 2042)!;
    // £10,000 State Pension plus a grossed-up inherited draw of £11,857.50
    // leaves £20,000 after tax, so £1,857.50 is taxed.
    expect(year.people[1].income).toBeCloseTo(20000, 0);
    expect(year.people[1].tax).toBeCloseTo(1857.5, 1);
  });

  it('applies a what-if spending factor to survivor spending too (#12076)', () => {
    const rows = buildCashflow(couple(70), 30000, 2026, undefined, 0, {
      spendingFactor: 0.9,
    });
    const after = rows.find((r) => r.year === 2036)!;
    expect(after.survivor).toBe(true);
    // Two thirds of £30,000, then 10% less.
    expect(after.spending).toBeCloseTo(18000, 6);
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
    expect(first.total).toBeCloseTo(55000, 0);
    expect(first.gap).toBeCloseTo(0, 0);
  });

  it('caps the pot draw at what the pot holds, as the cashflow does', () => {
    const p = person('r', 1966, 60, 93, 50000);
    p.forecast.forecast = p.forecast.forecast.map((e) => ({ ...e, income: 0 }));
    p.forecast.projected_pot_gbp = 20_000;
    const [first] = buildCashflow([p], 50000, 2026);
    expect(first.total).toBeCloseTo(20_000 - (20_000 - 5_000 - 12_570) * 0.2);
    expect(first.gap).toBeCloseTo(first.total! - 50000, 0);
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
    // Retired with £12,000 of spending, the savings built up while working
    // pay the target first; the pot is left invested until they run out.
    expect(rows[2]).toMatchObject({
      total: 0,
      spending: 12000,
      net: -12000,
      savingsUsed: 12000,
    });
    expect(rows[2].pensionPot).toBeCloseTo(rows[1].pensionPot);
  });

  it('starts the balance from existing savings', () => {
    const [first] = buildCashflow([worker], 12000, 2026, 2000, 100000);
    expect(first.balance).toBeCloseTo(108319.6);
  });

  it('adds lump sums and keeps a running balance', () => {
    expect(rows.map((r) => Math.round(r.balance))).toEqual([
      8320, 26639, 14639, 2639, 0,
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
    expect(rows[2].net).toBe(0);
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

describe('buildCashflow savings drawdown', () => {
  // a is already retired at 66, so every year is a spending year.
  const rows = buildCashflow(
    [person('a', 1960, 60, 90, 5000)],
    30000,
    2026,
    2000,
    100000
  );

  it('pays the spending gap from savings before touching the pot', () => {
    expect(rows[0].spending).toBe(30000);
    expect(rows[0].savingsUsed).toBe(30000);
    expect(rows[0].net).toBe(-30000);
    expect(rows[0].balance).toBeCloseTo(70000);
    // The pot still grows; it is not drawn while savings can pay.
    expect(rows[0].pensionPot).toBeCloseTo(100000);
  });

  it('keeps the verdict a shortfall when savings pay it', () => {
    // Savings are not income, so the year still reads as a £30,000
    // shortfall; the savings that paid it are named separately (#11597).
    expect(rows[0].total).toBe(0);
    expect(rows[0].gap).toBe(-30000);
    expect(savingsCovered(rows[0])).toBe(30000);
    // A year whose income meets spending has no shortfall to cover.
    expect(savingsCovered(rows[5])).toBe(0);
  });

  it('draws the pot only once the savings are used up', () => {
    // State Pension starts at 67, so 2027-2029 need £20k a year from savings.
    expect(rows[1].savingsUsed).toBe(20000);
    expect(rows[1].balance).toBeCloseTo(50000);
    expect(rows[4].savingsUsed).toBe(10000);
    expect(rows[4].balance).toBeCloseTo(0);
    // 2031 has no savings left, so the pot covers the whole gap.
    expect(rows[5].savingsUsed).toBe(0);
    expect(rows[5].net).toBeCloseTo(0, 1);
    expect(rows[5].pensionPot).toBeLessThan(rows[4].pensionPot);
  });
});

describe('a budget kept as line items', () => {
  // a retires in 2036 (age 60); the mortgage ends in 2035.
  const budget = {
    expense_items: [
      {
        label: 'Mortgage',
        amount: 900,
        frequency: 'monthly' as const,
        end_year: 2035,
      },
      { label: 'Groceries', amount: 400, frequency: 'monthly' as const },
    ],
  };
  const rows = buildCashflow(
    [person('a', 1976, 60, 90, 5000)],
    24000,
    2026,
    budget
  );
  const row = (year: number) => rows.find((r) => r.year === year)!;

  it('keeps the lines after retirement instead of one retirement figure', () => {
    expect(row(2036).spending).toBeCloseTo(400 * 12);
  });

  it('stops a line from the year it ends', () => {
    expect(row(2035).spending).toBeCloseTo((900 + 400) * 12);
    expect(row(2036).spending).toBeCloseTo(400 * 12);
  });

  it('lists each line as an outgoing and adds up to the year spending', () => {
    const outgoings = row(2035).lines.filter(
      (line) => line.direction === 'outgoing'
    );
    const total = outgoings.reduce((sum, line) => sum + line.amount, 0);

    expect(outgoings.map((line) => line.item)).toEqual([
      'Mortgage',
      'Groceries',
    ]);
    expect(total).toBeCloseTo(row(2035).spending ?? 0);
  });

  it("adds up its income lines to the row's income and lump sums", () => {
    const income = row(2036).lines
      .filter((line) => line.direction === 'income')
      .reduce((sum, line) => sum + line.amount, 0);

    expect(income).toBeCloseTo(row(2036).total + row(2036).lumpSum);
  });
});

describe('buildCashflow pot path before retirement (#11806)', () => {
  /** A made-up path: `start` growing by `rate` a year, ending on the projected pot. */
  function withPath(
    base: CashflowPerson,
    start: number,
    rate: number
  ): CashflowPerson {
    const retireYear =
      Number(base.forecast.dob.slice(0, 4)) + base.forecast.retirement_age;
    const years = Array.from(
      { length: retireYear - 2026 },
      (_, i) => 2026 + i
    );
    const pot_path = years.map((year, i) => ({
      year,
      pot_gbp: start * (1 + rate) ** (i + 1),
    }));
    const last = pot_path[pot_path.length - 1]?.pot_gbp ?? start;
    return {
      ...base,
      forecast: { ...base.forecast, projected_pot_gbp: last, pot_path },
    };
  }
  const potOf = (rows: ReturnType<typeof buildCashflow>, year: number) =>
    rows.find((row) => row.year === year)!.pensionPots;

  it('grows a working pot each year and ends on the retirement-date pot', () => {
    const a = withPath(person('a', 1976, 60, 90, 5000), 100000, 0.1);
    const rows = buildCashflow([a], 30000, 2026);
    const working = rows.filter((row) => row.year < 2036);
    working.slice(1).forEach((row, i) => {
      expect(row.pensionPot).toBeGreaterThan(working[i].pensionPot);
    });
    expect(working[0].pensionPot).toBeLessThan(a.forecast.projected_pot_gbp);
    expect(working[working.length - 1].pensionPot).toBeCloseTo(
      a.forecast.projected_pot_gbp,
      2
    );
  });

  it('stays flat with no growth and no contributions', () => {
    const a = withPath(person('a', 1976, 60, 90, 5000), 100000, 0);
    const rows = buildCashflow([a], 30000, 2026);
    rows
      .filter((row) => row.year < 2036)
      .forEach((row) => expect(row.pensionPot).toBeCloseTo(100000, 2));
  });

  it('leaves the retirement year and everything after it unchanged', () => {
    const plain = person('a', 1976, 60, 90, 5000);
    const before = buildCashflow([plain], 30000, 2026);
    const after = buildCashflow([withPath(plain, 100000, 0.1)], 30000, 2026);
    // projected_pot_gbp is the same in both: only the working years differ.
    const keep = (rows: typeof before) => rows.filter((r) => r.year >= 2036);
    const same = withPath(plain, 100000, 0.1);
    same.forecast.projected_pot_gbp = plain.forecast.projected_pot_gbp;
    const matched = buildCashflow([same], 30000, 2026);
    expect(JSON.stringify(keep(matched))).toBe(JSON.stringify(keep(before)));
    expect(after[0].pensionPot).not.toBe(before[0].pensionPot);
  });

  it('uses the path for the part first year too', () => {
    const a = withPath(person('a', 1976, 60, 90, 5000), 100000, 0.1);
    const rows = buildCashflow([a], 30000, 2026, undefined, 0, {
      today: new Date(2026, 8, 1),
    });
    expect(rows[0].pensionPot).toBeCloseTo(110000, 2);
  });

  it('follows each partner along their own path when they retire apart', () => {
    const a = withPath(person('a', 1976, 60, 90, 5000), 100000, 0.1);
    const b = withPath(person('b', 1980, 65, 95, 8000), 50000, 0.05);
    const rows = buildCashflow([a, b], 30000, 2026);
    const at2030 = potOf(rows, 2030);
    expect(at2030[0].balance).toBeCloseTo(100000 * 1.1 ** 5, 2);
    expect(at2030[1].balance).toBeCloseTo(50000 * 1.05 ** 5, 2);
    // a has retired by 2036 and draws down; b is still working and still rises.
    expect(potOf(rows, 2037)[0].balance).toBeLessThan(
      a.forecast.projected_pot_gbp * 1.0001
    );
    expect(potOf(rows, 2040)[1].balance).toBeGreaterThan(
      potOf(rows, 2039)[1].balance
    );
  });

  it('ignores the path for someone already retired', () => {
    const old = person('old', 1960, 60, 90, 5000);
    old.forecast.pot_path = [{ year: 2026, pot_gbp: 1 }];
    const rows = buildCashflow([old], 30000, 2026);
    expect(rows[0].people[0].status).toBe('retired');
    expect(rows[0].pensionPot).toBeGreaterThan(1);
  });

  it('keeps a pot locked until the access age growing after early retirement', () => {
    const early = withPath(person('early', 1976, 55, 90, 5000), 100000, 0.1);
    early.forecast.pension_access_age = 57;
    early.forecast.investment_growth_pct = 5;
    const rows = buildCashflow([early], 40000, 2026);
    const at = (year: number) => rows.find((r) => r.year === year)!;
    // Retires in 2031; 2030 is the last working year.
    expect(at(2030).pensionPot).toBeGreaterThan(at(2029).pensionPot);
    expect(at(2030).pensionPot).toBeCloseTo(early.forecast.projected_pot_gbp, 2);
    expect(at(2031).pensionPot).toBeGreaterThan(at(2030).pensionPot);
    expect(at(2032).pensionPot).toBeGreaterThan(at(2031).pensionPot);
  });
  it('falls back to the pot balance when the API sends no path', () => {
    const a = withPath(person('a', 1976, 60, 90, 5000), 100000, 0.1);
    delete a.forecast.pot_path;
    const rows = buildCashflow([a], 30000, 2026);
    rows
      .filter((row) => row.year < 2036)
      .forEach((row) =>
        expect(row.pensionPot).toBeCloseTo(a.forecast.projected_pot_gbp, 2)
      );
  });

  it('shows a passed-on pot at its own balance, not the path', () => {
    // b's plan ends first (age 70); a keeps working and inherits b's pot.
    const a = withPath(person('a', 1976, 65, 95, 5000), 100000, 0.1);
    const b = person('b', 1950, 60, 70, 5000);
    b.forecast.pot_path = [{ year: 2026, pot_gbp: 1 }];
    const rows = buildCashflow([a, b], 30000, 2026);
    const later = rows.find((row) => row.year === 2035)!;
    const bPot = later.pensionPots.find((pot) => pot.owner === 'b')!;
    expect(bPot.balance).not.toBe(1);
  });
});

describe('drawdown strategy', () => {
  // Retired at 60 in 2026 with a £400,000 pot and £100,000 of savings.
  const run = (drawdown?: Partial<Drawdown>, savings = 100000) =>
    buildCashflow(
      [person('a', 1966, 60, 90, 20000)],
      30000,
      2026,
      undefined,
      savings,
      { drawdown: drawdown && { ...DEFAULT_DRAWDOWN, ...drawdown } }
    );
  const sum = (rows: ReturnType<typeof run>, key: 'taxFreeDrawn' | 'taxableDrawn') =>
    rows.reduce((total, row) => total + row[key], 0);

  it('changes nothing when no strategy is chosen', () => {
    expect(run({})).toEqual(run());
  });

  it('takes 25% of each default withdrawal tax-free', () => {
    const first = run()[0];
    expect(first.taxFreeDrawn).toBeCloseTo(first.taxableDrawn / 3, 2);
    expect(first.savingsUsed).toBeGreaterThan(0);
  });

  it('pays staged tax-free cash in equal instalments, then stops', () => {
    const rows = run({ taxFreeCash: 'staged', taxFreeYears: 4 });
    expect(rows.slice(0, 4).map((r) => Math.round(r.taxFreeDrawn))).toEqual([
      25000, 25000, 25000, 25000,
    ]);
    expect(rows[4].taxFreeDrawn).toBe(0);
    expect(sum(rows, 'taxFreeDrawn')).toBeCloseTo(100000, 2);
  });

  it('makes a one-year stage a single lump sum that adds to savings', () => {
    const rows = run({ taxFreeCash: 'staged', taxFreeYears: 1 });
    expect(rows[0].taxFreeDrawn).toBeCloseTo(100000, 2);
    expect(rows[1].taxFreeDrawn).toBe(0);
    expect(rows[0].savingsUsed).toBe(0);
    expect(rows[0].balance!).toBeGreaterThan(100000);
  });

  it('draws everything else as taxable once tax-free cash is staged', () => {
    const rows = run({ taxFreeCash: 'staged', taxFreeYears: 2 });
    // Once the two instalments are paid, any withdrawal is wholly taxable.
    const later = rows.slice(2).filter((r) => r.taxableDrawn > 0);
    expect(later.length).toBeGreaterThan(0);
    expect(later.every((r) => r.taxFreeDrawn === 0)).toBe(true);
  });

  it('caps tax-free cash at the lump sum allowance setting', () => {
    const rows = run({
      taxFreeCash: 'staged',
      taxFreeYears: 2,
      lumpSumAllowance: 40000,
    });
    expect(sum(rows, 'taxFreeDrawn')).toBeCloseTo(40000, 2);
    const each = run({ lumpSumAllowance: 40000 });
    expect(sum(each, 'taxFreeDrawn')).toBeCloseTo(40000, 2);
  });

  it('spends savings before the pension by default', () => {
    const first = run()[0];
    expect(first.savingsUsed).toBeCloseTo(30000, 2);
    expect(first.taxFreeDrawn + first.taxableDrawn).toBe(0);
  });

  it('draws the pension up to the personal allowance before savings', () => {
    const first = run({ order: 'allowance_first' })[0];
    expect(first.taxableDrawn).toBeCloseTo(12570, 2);
    expect(first.taxFreeDrawn).toBeCloseTo(12570 / 3, 2);
    expect(first.people[0].tax).toBeCloseTo(0, 2);
    expect(first.savingsUsed).toBeCloseTo(30000 - 12570 * (4 / 3), 2);
  });

  it('uses the personal allowance setting', () => {
    const first = run({ order: 'allowance_first', personalAllowance: 8000 })[0];
    expect(first.taxableDrawn).toBeCloseTo(8000, 2);
  });

  const band = (
    drawdown: Partial<Drawdown>,
    spending: number,
    savings = 100000,
    retireAt = 60
  ) =>
    buildCashflow(
      [person('a', 1966, retireAt, 90, 20000)],
      spending,
      2026,
      undefined,
      savings,
      { drawdown: { ...DEFAULT_DRAWDOWN, order: 'basic_rate_first', ...drawdown } }
    );

  it('grosses up for basic-rate tax so savings are not touched', () => {
    const first = band({}, 40000)[0];
    expect(first.people[0].income).toBeCloseTo(40000, 1);
    expect(first.people[0].tax).toBeGreaterThan(0);
    expect(first.people[0].tax).toBeCloseTo(
      0.2 * (first.taxableDrawn - 12570),
      1
    );
    expect(first.savingsUsed).toBeCloseTo(0, 1);
  });

  it('stops at the basic-rate limit, with 25% tax-free, then uses savings', () => {
    const first = band({}, 80000)[0];
    expect(first.taxableDrawn).toBeCloseTo(50270, 1);
    expect(first.taxFreeDrawn).toBeCloseTo(50270 / 3, 1);
    expect(first.people[0].tax).toBeCloseTo(7540, 1);
    expect(first.savingsUsed).toBeCloseTo(80000 - (50270 * (4 / 3) - 7540), 1);
  });

  it('uses the basic-rate limit setting', () => {
    const first = band({ basicRateLimit: 30000 }, 80000)[0];
    expect(first.taxableDrawn).toBeCloseTo(30000, 1);
  });

  it('counts State Pension against the basic-rate limit', () => {
    const at67 = band({ basicRateLimit: 20000 }, 80000, 1_000_000).find(
      (r) => r.people[0].age === 67
    )!;
    expect(at67.taxableDrawn).toBeCloseTo(20000 - 10000, 1);
  });

  it('fills the band and saves the surplus when asked to', () => {
    const first = band({ bandSurplus: 'save' }, 20000)[0];
    expect(first.taxableDrawn).toBeCloseTo(50270, 1);
    expect(first.savingsUsed).toBe(0);
    expect(first.net).toBeCloseTo(50270 * (4 / 3) - 7540 - 20000, 1);
    expect(first.balance).toBeCloseTo(100000 + first.net!, 1);
  });

  it('pays a shortfall above the filled band from savings', () => {
    const first = band({ bandSurplus: 'save' }, 80000)[0];
    expect(first.taxableDrawn).toBeCloseTo(50270, 1);
    expect(first.savingsUsed).toBeCloseTo(80000 - (50270 * (4 / 3) - 7540), 1);
  });

  it('leaves a tax-free inherited pot alone when filling the band', () => {
    // b's plan ends at 62, so their pot passes to a free of income tax.
    const rows = buildCashflow(
      [person('a', 1966, 60, 90, 20000), person('b', 1966, 60, 62, 20000)],
      20000,
      2026,
      undefined,
      100000,
      {
        drawdown: {
          ...DEFAULT_DRAWDOWN,
          order: 'basic_rate_first',
          bandSurplus: 'save',
        },
      }
    );
    const passed = rows.findIndex((r) => r.people[1].status === 'ended');
    const left = (i: number) => rows[i].pensionPots[1].balance;
    expect(left(passed)).toBeGreaterThan(0);
    expect(left(passed + 1)).toBeGreaterThanOrEqual(left(passed));
  });

  it('fills the band with wholly taxable draws once tax-free cash is staged', () => {
    const rows = band({ taxFreeCash: 'staged', taxFreeYears: 1 }, 80000);
    expect(rows[0].taxFreeDrawn).toBeCloseTo(100000, 1);
    expect(rows[0].taxableDrawn).toBeCloseTo(0, 1);
    expect(rows[1].taxableDrawn).toBeCloseTo(50270, 1);
  });

  it('uses savings alone before the pension access age', () => {
    const locked = person('a', 1976, 50, 90, 20000);
    locked.forecast.pension_access_age = 57;
    const first = buildCashflow([locked], 30000, 2026, undefined, 100000, {
      drawdown: { ...DEFAULT_DRAWDOWN, order: 'basic_rate_first' },
    })[0];
    expect(first.taxableDrawn).toBe(0);
    expect(first.savingsUsed).toBeCloseTo(30000, 1);
  });

  it('uses both allowances before taxing either person', () => {
    const first = buildCashflow(
      [person('a', 1966, 60, 90, 20000), person('b', 1966, 60, 90, 20000)],
      30000,
      2026,
      undefined,
      100000,
      { drawdown: { ...DEFAULT_DRAWDOWN, order: 'basic_rate_first' } }
    )[0];
    expect(first.people[0].tax + first.people[1].tax).toBeCloseTo(0, 1);
    expect(first.savingsUsed).toBeCloseTo(0, 1);
  });

  it('counts State Pension against the allowance first', () => {
    // From 67 the person() fixture pays £10,000 State Pension a year.
    const rows = run({ order: 'allowance_first' }, 1_000_000);
    const at67 = rows.find((r) => r.people[0].age === 67)!;
    expect(at67.taxableDrawn).toBeCloseTo(12570 - 10000, 2);
  });

  it('never draws more than the spending need to fill the allowance', () => {
    const rows = buildCashflow(
      [person('a', 1966, 60, 90, 20000)],
      6000,
      2026,
      undefined,
      100000,
      { drawdown: { ...DEFAULT_DRAWDOWN, order: 'allowance_first' } }
    );
    expect(rows[0].taxFreeDrawn + rows[0].taxableDrawn).toBeCloseTo(6000, 2);
    expect(rows[0].savingsUsed).toBeCloseTo(0, 2);
  });

  it('turns to savings after the allowance, then back to the pension', () => {
    const rows = run({ order: 'allowance_first' });
    const drained = rows.find((r) => r.balance !== null && r.balance <= 0);
    // Once savings run out the pension covers the rest of the spending.
    const after = rows[rows.indexOf(drained!) + 1];
    expect(after.taxableDrawn).toBeGreaterThan(12570);
  });

  it('stages tax-free cash from the whole pot when allowance-first is also chosen', () => {
    const rows = run({
      taxFreeCash: 'staged',
      taxFreeYears: 4,
      order: 'allowance_first',
    });
    // Staged cash is taken before the allowance draw, so it is 25% of the
    // full pot and the allowance is then filled with taxable draws.
    expect(sum(rows, 'taxFreeDrawn')).toBeCloseTo(100000, 2);
    expect(rows[0].taxFreeDrawn).toBeCloseTo(25000, 2);
    expect(rows[0].taxableDrawn).toBeCloseTo(5000, 2);
  });
});

describe('retirementYearIncome (#11868)', () => {
  it('matches the first retired row of the cashflow, not the spending target', () => {
    const rows = buildCashflow(
      [person('a', 1976, 60, 90, 5000), person('b', 1980, 65, 95, 8000)],
      30000,
      2026
    );
    const income = retirementYearIncome(rows, 0)!;
    const row = rows.find((r) => r.year === income.year)!;
    expect(income.year).toBe(2036);
    expect(income.breakdown.defined_contribution_annual).toBe(
      row.people[0].taxFreeDrawn + row.people[0].taxableDrawn
    );
    // The pot pays only part of a household target that others share.
    expect(income.total).toBeLessThan(30000);
    expect(income.savingsUsed).toBe(row.savingsUsed);
  });

  it('is null for someone who never reaches retirement in the rows', () => {
    expect(retirementYearIncome([], 0)).toBeNull();
  });
});

describe('a fall in the pots at retirement (#12121)', () => {
  const run = (retirementPotFactor?: number) =>
    buildCashflow(
      [person('a', 1976, 60, 90, 5000), person('b', 1980, 65, 95, 8000)],
      30000,
      2026,
      undefined,
      0,
      { retirementPotFactor }
    );
  const planned = run();
  const fallen = run(0.7);
  // a is the first to retire, in 2036.
  const at = (rows: typeof planned, year: number) =>
    rows.find((row) => row.year === year)!;

  it('changes nothing before the first retired year', () => {
    const before = (rows: typeof planned) =>
      rows.filter((row) => row.year < 2036);
    expect(before(fallen)).toEqual(before(planned));
  });

  it('takes the share from every pot, once', () => {
    // One market, so b's pot falls too, though b works until 2045. It is not
    // drawn or grown while b works, which leaves it at exactly the lower value.
    const bPot = (year: number) =>
      at(fallen, year).pensionPots.find((pot) => pot.owner === 'b')!.balance;
    expect(bPot(2036)).toBeCloseTo(160000 * 0.7);
    expect(bPot(2037)).toBeCloseTo(160000 * 0.7);
    expect(at(fallen, 2036).pensionPot).toBeLessThan(
      at(planned, 2036).pensionPot
    );
  });

  it('is applied in the current year to someone already retired', () => {
    const retired = person('a', 1960, 60, 90, 5000);
    const lower = person('a', 1960, 60, 90, 5000);
    lower.forecast.projected_pot_gbp *= 0.7;
    expect(
      buildCashflow([retired], 30000, 2026, undefined, 0, {
        retirementPotFactor: 0.7,
      }).map((row) => row.pensionPot)
    ).toEqual(
      buildCashflow([lower], 30000, 2026).map((row) => row.pensionPot)
    );
  });
});

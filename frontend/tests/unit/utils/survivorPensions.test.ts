import { describe, expect, it } from 'vitest';

import type { PensionAnnuity, PensionDbScheme } from '@/api';
import {
  buildCashflow,
  survivorDbIncome,
  type CashflowPerson,
  type CashflowRow,
} from '@/utils/pensionCashflow';
import {
  endPlanAt,
  planEndRange,
  survivorWhatIf,
} from '@/utils/survivorWhatIf';

/** Invented people: b's plan runs past a's, which ends the year a turns `until`. */
function person(
  owner: string,
  birth: number,
  retirementAge: number,
  until: number,
  options: {
    pot?: number;
    db?: number;
    schemes?: PensionDbScheme[];
    annuity?: PensionAnnuity;
  } = {}
): CashflowPerson {
  const currentAge = 2026 - birth;
  return {
    owner,
    name: owner.toUpperCase(),
    contributionAnnual: 0,
    pensionMethod: 'net_pay',
    dbPensions: options.schemes,
    annuity: options.annuity,
    forecast: {
      dob: `${birth}-06-15`,
      retirement_age: retirementAge,
      current_age: currentAge,
      forecast: Array.from({ length: until - currentAge }, (_, i) => ({
        age: currentAge + i,
        income: options.db ?? 0,
        defined_benefit_income: options.db ?? 0,
        state_pension_income: 0,
      })),
      projected_pot_gbp: options.pot ?? 0,
      pension_pot_gbp: 0,
      earliest_retirement_age: null,
      retirement_income_breakdown: { defined_contribution_annual: 0 },
    },
  };
}

const scheme = (survivor_pct?: number): PensionDbScheme => ({
  name: 'Works',
  annual_income_gbp: 10000,
  normal_retirement_age: 60,
  ...(survivor_pct === undefined ? {} : { survivor_pct }),
});

const byYear = (rows: CashflowRow[], year: number) =>
  rows.find((row) => row.year === year)!;

describe('survivor pensions (#12097)', () => {
  // a is 66 in 2026 and their plan ends in 2030, the year they turn 70.
  const couple = (pct?: number) => [
    person('a', 1960, 60, 70, { db: 10000, schemes: [scheme(pct)] }),
    person('b', 1962, 60, 80),
  ];

  it('pays a scheme with no survivor share to nobody, as before', () => {
    const without = buildCashflow(couple(), 0, 2026);
    const none = buildCashflow(
      [person('a', 1960, 60, 70, { db: 10000 }), person('b', 1962, 60, 80)],
      0,
      2026
    );
    expect(without.map((row) => row.total)).toEqual(
      none.map((row) => row.total)
    );
    expect(byYear(without, 2030).people[1].survivorDb).toBeUndefined();
  });

  it('pays half to the partner from the year the plan ends', () => {
    const rows = buildCashflow(couple(50), 0, 2026);
    expect(byYear(rows, 2029).people[1].survivorDb).toBeUndefined();
    const first = byYear(rows, 2030);
    expect(first.people[0].status).toBe('ended');
    expect(first.people[1].survivorDb).toBe(5000);
    // Within the personal allowance, so all of it is income after tax.
    expect(first.people[1].income).toBe(5000);
    expect(byYear(rows, 2035).people[1].survivorDb).toBe(5000);
  });

  it('names the survivor pension in the year download, netting to income', () => {
    const first = byYear(buildCashflow(couple(50), 0, 2026), 2030);
    const lines = first.lines.filter((line) => line.person === 'B');
    expect(lines).toContainEqual({
      direction: 'income',
      person: 'B',
      item: "Survivor's pension - Works (from A)",
      amount: 5000,
    });
    const net = lines.reduce((sum, line) => sum + line.amount, 0);
    expect(net).toBeCloseTo(first.people[1].income, 6);
  });

  it('adds up the survivor share across schemes', () => {
    expect(
      survivorDbIncome({
        ...couple()[0],
        dbPensions: [scheme(50), { ...scheme(), annual_income_gbp: 4000 }],
      })
    ).toBe(5000);
  });

  it('continues a joint-life annuity at its share and stops a single-life one', () => {
    const annuity: PensionAnnuity = {
      price_gbp: 50000,
      annual_income_gbp: 3000,
      start_age: 66,
      increase: 'inflation',
      tax_free_cash_gbp: 0,
    };
    const run = (joint?: number) =>
      buildCashflow(
        [
          person('a', 1960, 66, 70, {
            pot: 60000,
            annuity: {
              ...annuity,
              ...(joint === undefined ? {} : { joint_life_pct: joint }),
            },
          }),
          person('b', 1962, 60, 80),
        ],
        0,
        2026
      );
    const single = byYear(run(), 2030);
    expect(single.people[1].annuityIncome).toBeUndefined();
    const joint = byYear(run(50), 2030);
    expect(joint.people[1].survivorAnnuity).toBe(1500);
    expect(joint.people[1].annuityIncome).toBe(1500);
    expect(joint.annuityIncome).toBe(1500);
    expect(joint.lines).toContainEqual({
      direction: 'income',
      person: 'B',
      item: 'Joint-life annuity (from A)',
      amount: 1500,
    });
  });

  it('pays no joint-life share on an annuity the plan never bought; the pot passes on whole', () => {
    // a's plan ends in 2030, two years before the annuity's purchase age.
    const rows = buildCashflow(
      [
        person('a', 1960, 66, 70, {
          pot: 60000,
          annuity: {
            price_gbp: 50000,
            annual_income_gbp: 3000,
            start_age: 72,
            increase: 'inflation',
            tax_free_cash_gbp: 0,
            joint_life_pct: 50,
          },
        }),
        person('b', 1962, 60, 80),
      ],
      0,
      2026
    );
    const first = byYear(rows, 2030);
    expect(first.people[0].status).toBe('ended');
    expect(first.people[1].survivorAnnuity).toBeUndefined();
    expect(first.annuityIncome).toBeUndefined();
    // Nothing was spent on the annuity, so the whole pot is still there for b.
    expect(first.pensionPots.find((pot) => pot.owner === 'a')?.balance).toBe(
      60000
    );
  });
});

describe('if one of us dies at age X (#12097)', () => {
  const working = person('a', 1976, 60, 90, { pot: 300000 });
  working.forecast.pension_pot_gbp = 100000;
  working.forecast.pot_path = [
    { year: 2026, pot_gbp: 110000 },
    { year: 2027, pot_gbp: 120000 },
  ];

  it('offers ages from next year to the year before the plan ends', () => {
    expect(planEndRange(working)).toEqual({ min: 51, max: 89, until: 90 });
  });

  it('ends the plan in the year they turn that age, with the pot as it stood', () => {
    // 52 in 2028, so the last row is 2027, when the pot stood at 120,000.
    const ended = endPlanAt(working, 52);
    expect(ended.forecast.forecast.map((item) => item.age)).toEqual([50, 51]);
    expect(ended.forecast.projected_pot_gbp).toBe(120000);
    // A retired person's pot is already being drawn, so it is left alone.
    const late = endPlanAt(working, 70);
    expect(late.forecast.projected_pot_gbp).toBe(300000);
  });

  it("shows the survivor's first year alone, with the survivor pension", () => {
    const plan = {
      people: [
        person('a', 1960, 60, 90, { db: 10000, schemes: [scheme(50)] }),
        person('b', 1962, 60, 90),
      ],
      targetAnnual: 9000,
      isas: { total: 50000 },
    };
    const result = survivorWhatIf(plan, 0, 75, new Date(2026, 5, 1));
    expect(result.first).toMatchObject({
      year: 2035,
      age: 73,
      survivorPension: 5000,
      income: 5000,
      spending: 6000,
      gap: -1000,
    });
    expect(result.first?.survivor.owner).toBe('b');
    expect(result.hasPensions).toBe(true);
  });

  it('says nobody is left when the other plan has ended first', () => {
    const plan = {
      people: [person('a', 1960, 60, 90), person('b', 1962, 60, 70)],
      targetAnnual: 9000,
      isas: { total: 0 },
    };
    expect(survivorWhatIf(plan, 0, 80, new Date(2026, 5, 1)).first).toBeNull();
  });
});

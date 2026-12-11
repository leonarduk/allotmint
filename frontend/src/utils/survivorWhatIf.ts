import {
  retirementDate,
  type CashflowPerson,
  type CashflowRow,
} from './pensionCashflow';
import { whatIfCashflow, type WhatIfPlan } from './pensionWhatIf';

/**
 * "If one of us dies at age X" (#12097): the plan's own cashflow with one
 * person's plan ending at an age chosen here instead of their "Plan until
 * age". Read only; the saved plan is untouched.
 */

/** The ages one plan can end at here, or null when there is no choice. */
export type PlanEndRange = { min: number; max: number; until: number };

/**
 * From next year's birthday (this year's row is kept) to the year before the
 * person's own plan-until age, which the plan itself already shows.
 */
export function planEndRange(person: CashflowPerson): PlanEndRange | null {
  const ages = person.forecast.forecast.map((item) => item.age);
  if (ages.length < 2) return null;
  const min = Math.min(...ages) + 1;
  const max = Math.max(...ages);
  return { min, max, until: max + 1 };
}

/**
 * The person with their plan ending in the year they turn `age`: their
 * forecast rows stop the year before, so their pay, State Pension and defined
 * benefit income stop and their pot passes to the survivor, as when a plan
 * ends at its own age. Someone still working then leaves the pot as it stood
 * at the end of that last year, not the value it would reach at retirement.
 */
export function endPlanAt(person: CashflowPerson, age: number): CashflowPerson {
  const { forecast } = person;
  const lastYear = retirementDate(forecast.dob, age - 1).getFullYear();
  const working = age - 1 < forecast.retirement_age;
  const potThen =
    forecast.pot_path?.find((item) => item.year === lastYear)?.pot_gbp ??
    forecast.pension_pot_gbp;
  return {
    ...person,
    forecast: {
      ...forecast,
      forecast: forecast.forecast.filter((item) => item.age < age),
      ...(working ? { projected_pot_gbp: potThen } : {}),
    },
  };
}

/** What the survivor has in their first year alone. */
export type SurvivorYear = {
  year: number;
  survivor: CashflowPerson;
  /** The survivor's age that year. */
  age: number;
  /** Their income after tax, as the cashflow table shows it. */
  income: number;
  /** Survivor's pensions from the one whose plan ended, before tax. */
  survivorPension: number;
  spending: number | null;
  /** The row's income less spending; null when not comparable. */
  gap: number | null;
};

export type SurvivorWhatIf = {
  /** The cashflow with the chosen plan ending early. */
  rows: CashflowRow[];
  people: CashflowPerson[];
  /** Null when the other plan has ended by then, so nobody is left alone. */
  first: SurvivorYear | null;
  /** True when the one whose plan ends has a DB scheme or an annuity. */
  hasPensions: boolean;
};

/** The same cashflow the verdict is read from, with `index`'s plan ending at `age`. */
export function survivorWhatIf(
  plan: WhatIfPlan,
  index: number,
  age: number,
  today: Date
): SurvivorWhatIf {
  const people = plan.people.map((person, i) =>
    i === index ? endPlanAt(person, age) : person
  );
  const rows = whatIfCashflow({ ...plan, people }, today);
  const at = rows.findIndex(
    (row) =>
      row.people[index]?.status === 'ended' &&
      row.people.some((entry) => entry.status !== 'ended')
  );
  const row = at < 0 ? null : rows[at];
  const other = row ? row.people.findIndex((e) => e.status !== 'ended') : -1;
  const ended = plan.people[index];
  const entry = row && other >= 0 ? row.people[other] : null;
  return {
    rows,
    people,
    first:
      row && entry
        ? {
            year: row.year,
            survivor: people[other],
            age: entry.age,
            income: entry.income,
            survivorPension:
              (entry.survivorDb ?? 0) + (entry.survivorAnnuity ?? 0),
            spending: row.spending,
            gap: row.gap,
          }
        : null,
    hasPensions:
      (ended.dbPensions?.length ?? 0) > 0 || ended.annuity !== undefined,
  };
}

import type { PensionForecastResponse } from '../api';

export type CashflowPerson = {
  owner: string;
  name: string;
  forecast: PensionForecastResponse;
};

/** `ended` is past the age the person planned until. */
export type CashflowStatus = 'working' | 'retired' | 'ended';

export type CashflowRow = {
  year: number;
  people: { age: number; income: number; status: CashflowStatus }[];
  total: number;
  /** Income less target spending; null while anyone is still working. */
  gap: number | null;
};

/** The age the forecast series starts at, which is the age today. */
const startAge = (person: CashflowPerson) =>
  Math.floor(person.forecast.current_age);

/** The calendar year of an age on the forecast's timeline. */
const yearAtAge = (person: CashflowPerson, age: number, currentYear: number) =>
  currentYear + age - startAge(person);

/** The date the person reaches their planned retirement age. */
export function retirementDate(dob: string, retirementAge: number): Date {
  const [year, month, day] = dob.split('-').map(Number);
  return new Date(year + retirementAge, month - 1, day);
}

function personYear(person: CashflowPerson, year: number, currentYear: number) {
  const { forecast } = person;
  const age = startAge(person) + year - currentYear;
  const entry = forecast.forecast.find((item) => item.age === age);
  if (!entry) return { age, income: 0, status: 'ended' as const };
  const retired = age >= forecast.retirement_age;
  // The forecast series holds state and defined benefit pensions only; the
  // defined contribution income starts at retirement.
  const drawdown = retired
    ? (forecast.retirement_income_breakdown?.defined_contribution_annual ?? 0)
    : 0;
  return {
    age,
    income: entry.income + drawdown,
    status: retired ? ('retired' as const) : ('working' as const),
  };
}

/**
 * The first year everyone is retired, then each later such year in which the
 * combined income changes (typically as State Pensions start).
 */
export function incomeMilestones(rows: CashflowRow[]): CashflowRow[] {
  const retired = rows.filter((row) =>
    row.people.every((entry) => entry.status === 'retired')
  );
  return retired.filter(
    (row, i) => i === 0 || row.total !== retired[i - 1].total
  );
}

/**
 * Household pension income by calendar year, from the first retirement (or the
 * current year) until the last person's plan ends. Ages follow the forecast's
 * timeline: today's age this year, one more each year after.
 */
export function buildCashflow(
  people: CashflowPerson[],
  targetAnnual: number,
  currentYear: number
): CashflowRow[] {
  const retirementYears = people.map((person) =>
    yearAtAge(person, person.forecast.retirement_age, currentYear)
  );
  const first = Math.max(currentYear, Math.min(...retirementYears));
  const last = Math.max(
    ...people.flatMap((person) =>
      person.forecast.forecast.map((item) =>
        yearAtAge(person, item.age, currentYear)
      )
    )
  );
  const rows: CashflowRow[] = [];
  for (let year = first; year <= last; year += 1) {
    const entries = people.map((person) =>
      personYear(person, year, currentYear)
    );
    const total = entries.reduce((sum, entry) => sum + entry.income, 0);
    const working = entries.some((entry) => entry.status === 'working');
    rows.push({
      year,
      people: entries,
      total,
      gap: working ? null : total - targetAnnual,
    });
  }
  return rows;
}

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

const birthYear = (person: CashflowPerson) =>
  Number(person.forecast.dob.slice(0, 4));

const retirementYear = (person: CashflowPerson) =>
  birthYear(person) + person.forecast.retirement_age;

/** The date the person reaches their planned retirement age. */
export function retirementDate(dob: string, retirementAge: number): Date {
  const [year, month, day] = dob.split('-').map(Number);
  return new Date(year + retirementAge, month - 1, day);
}

function personYear(person: CashflowPerson, year: number) {
  const { forecast } = person;
  const age = year - birthYear(person);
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
 * current year) until the last person's plan ends. A person's age in a year is
 * the age they reach during it.
 */
export function buildCashflow(
  people: CashflowPerson[],
  targetAnnual: number,
  currentYear: number
): CashflowRow[] {
  const first = Math.max(currentYear, Math.min(...people.map(retirementYear)));
  const last = Math.max(
    ...people.flatMap((person) =>
      person.forecast.forecast.map((item) => birthYear(person) + item.age)
    )
  );
  const rows: CashflowRow[] = [];
  for (let year = first; year <= last; year += 1) {
    const entries = people.map((person) => personYear(person, year));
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

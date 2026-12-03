import type { PensionForecastResponse, PensionLumpSum } from '../api';
import { takeHomePay, type PensionMethod } from './takeHomePay';

export type CashflowPerson = {
  owner: string;
  name: string;
  forecast: PensionForecastResponse;
  /** Gross pay before tax, received until retirement. */
  salaryGross?: number;
  /** This person's own pension contribution while working. */
  contributionAnnual: number;
  pensionMethod: PensionMethod;
  /** This person's share of what is spent each month before retirement. */
  expensesMonthly?: number;
  lumpSums?: PensionLumpSum[];
};

/** `ended` is past the age the person planned until. */
export type CashflowStatus = 'working' | 'retired' | 'ended';

export type CashflowEntry = {
  age: number;
  /** Take-home salary plus pension income. */
  income: number;
  status: CashflowStatus;
};

export type CashflowRow = {
  year: number;
  people: CashflowEntry[];
  total: number;
  lumpSum: number;
  /** Null while someone is working and no current expenses are known. */
  spending: number | null;
  /** Income and lump sums less spending; null when either side is unknown. */
  net: number | null;
  /** Running total of `net`; a year without one only adds its lump sums. */
  balance: number;
  /** Income less retirement spending; null while anyone is working. */
  gap: number | null;
};

/** The age the forecast series starts at, which is the age today. */
const startAge = (person: CashflowPerson) =>
  Math.floor(person.forecast.current_age);

/** The date the person reaches their planned retirement age. */
export function retirementDate(dob: string, retirementAge: number): Date {
  const [year, month, day] = dob.split('-').map(Number);
  return new Date(year + retirementAge, month - 1, day);
}

function salaryIn(person: CashflowPerson, age: number, year: number) {
  if (person.salaryGross === undefined) return 0;
  const statePensionAge = person.forecast.state_pension_age ?? Infinity;
  return takeHomePay({
    gross: person.salaryGross,
    contribution: person.contributionAnnual,
    method: person.pensionMethod,
    paysNationalInsurance: age < statePensionAge,
    year,
  }).takeHome;
}

function personYear(
  person: CashflowPerson,
  year: number,
  currentYear: number
): CashflowEntry {
  const { forecast } = person;
  const age = startAge(person) + year - currentYear;
  const entry = forecast.forecast.find((item) => item.age === age);
  if (!entry) return { age, income: 0, status: 'ended' };
  const retired = age >= forecast.retirement_age;
  const salary = retired ? 0 : salaryIn(person, age, year);
  // The forecast series holds state and defined benefit pensions only; the
  // defined contribution income starts at retirement.
  const drawdown = retired
    ? (forecast.retirement_income_breakdown?.defined_contribution_annual ?? 0)
    : 0;
  return {
    age,
    income: salary + entry.income + drawdown,
    status: retired ? 'retired' : 'working',
  };
}

const lumpSumsIn = (people: CashflowPerson[], year: number) =>
  people
    .flatMap((person) => person.lumpSums ?? [])
    .filter((lump) => lump.year === year)
    .reduce((sum, lump) => sum + lump.amount, 0);

/**
 * Current expenses of those still in the plan, or null unless each has given
 * theirs: a partial sum would overstate what is saved.
 */
function currentSpending(
  people: CashflowPerson[],
  entries: CashflowEntry[]
): number | null {
  const monthly = people
    .filter((_, i) => entries[i].status !== 'ended')
    .map((person) => person.expensesMonthly);
  if (!monthly.length || monthly.includes(undefined)) return null;
  return monthly.reduce<number>((sum, value) => sum + (value ?? 0) * 12, 0);
}

function cashflowYear(
  people: CashflowPerson[],
  retirementSpending: number,
  year: number,
  currentYear: number
): Omit<CashflowRow, 'balance'> {
  const entries = people.map((person) => personYear(person, year, currentYear));
  const total = entries.reduce((sum, entry) => sum + entry.income, 0);
  const lumpSum = lumpSumsIn(people, year);
  const working = entries.some((entry) => entry.status === 'working');
  const spending = working
    ? currentSpending(people, entries)
    : retirementSpending;
  const salariesKnown = entries.every(
    (entry, i) =>
      entry.status !== 'working' || people[i].salaryGross !== undefined
  );
  const known = spending !== null && salariesKnown;
  return {
    year,
    people: entries,
    total,
    lumpSum,
    spending,
    net: known ? total + lumpSum - spending : null,
    gap: working ? null : total - retirementSpending,
  };
}

/**
 * Household cashflow by calendar year, from the current year until the last
 * person's plan ends. Ages follow the forecast's timeline: today's age this
 * year, one more each year after. Current expenses apply while anyone is
 * working, retirement spending after.
 */
export function buildCashflow(
  people: CashflowPerson[],
  retirementSpending: number,
  currentYear: number
): CashflowRow[] {
  const last = Math.max(
    ...people.flatMap((person) =>
      person.forecast.forecast.map(
        (item) => currentYear + item.age - startAge(person)
      )
    )
  );
  const rows: CashflowRow[] = [];
  let balance = 0;
  for (let year = currentYear; year <= last; year += 1) {
    const row = cashflowYear(people, retirementSpending, year, currentYear);
    balance += row.net ?? row.lumpSum;
    rows.push({ ...row, balance });
  }
  return rows;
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

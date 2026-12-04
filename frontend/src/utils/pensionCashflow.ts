import type { PensionForecastResponse, PensionLumpSum } from '../api';
import {
  pensionIncomeTax,
  takeHomePay,
  type PensionMethod,
} from './takeHomePay';
import { drawPots, passOnPots, startingPots, type Pot } from './pensionPots';

export type CashflowPerson = {
  owner: string;
  name: string;
  forecast: PensionForecastResponse;
  /** Gross pay before tax, received until retirement. */
  salaryGross?: number;
  /** This person's own pension contribution while working. */
  contributionAnnual: number;
  pensionMethod: PensionMethod;
  lumpSums?: PensionLumpSum[];
};

/** `ended` is past the age the person planned until. */
export type CashflowStatus = 'working' | 'retired' | 'ended';

export type CashflowEntry = {
  age: number;
  /** Take-home salary plus pension income after income tax. */
  income: number;
  /** Income tax estimated on this year's pension income. */
  tax: number;
  status: CashflowStatus;
  /** True once a pot this person draws can no longer pay its yearly amount. */
  potEmpty: boolean;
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
  /** Savings at the start plus each `net`; null from the first year without one. */
  balance: number | null;
  /** Income less spending once anyone has stopped; null when not comparable. */
  gap: number | null;
  /** True when one of a couple is past their plan and spending drops. */
  survivor: boolean;
  /** Whose pension pot first falls short this year. */
  emptied: string[];
};

/** Share of household spending that continues after the first plan ends. */
export const SURVIVOR_SPENDING_SHARE = 2 / 3;

/** The age the forecast series starts at, which is the age today. */
const startAge = (person: CashflowPerson) =>
  Math.floor(person.forecast.current_age);

/** The date the person reaches their planned retirement age. */
export function retirementDate(dob: string, retirementAge: number): Date {
  const [year, month, day] = dob.split('-').map(Number);
  return new Date(year + retirementAge, month - 1, day);
}

function timelineIn(person: CashflowPerson, year: number, currentYear: number) {
  const age = startAge(person) + year - currentYear;
  const entry = person.forecast.forecast.find((item) => item.age === age);
  const status: CashflowStatus = !entry
    ? 'ended'
    : age >= person.forecast.retirement_age
      ? 'retired'
      : 'working';
  // The forecast series holds state and defined benefit pensions only.
  return { age, status, pension: entry?.income ?? 0 };
}

type Timeline = ReturnType<typeof timelineIn>;

/** Pay while working, before any tax on pensions received alongside it. */
function payIn(person: CashflowPerson, at: Timeline, year: number) {
  const working = at.status === 'working';
  const input = {
    gross: working ? (person.salaryGross ?? 0) : 0,
    contribution: working ? person.contributionAnnual : 0,
    method: person.pensionMethod,
    paysNationalInsurance:
      at.age < (person.forecast.state_pension_age ?? Infinity),
    year,
  };
  const takeHome =
    working && person.salaryGross !== undefined
      ? takeHomePay(input).takeHome
      : 0;
  return { input, takeHome };
}

function personYear(
  person: CashflowPerson,
  at: Timeline,
  year: number,
  pots: Pot[]
): CashflowEntry & { emptied: string[] } {
  const { age, status } = at;
  if (status === 'ended') {
    return { age, status, income: 0, tax: 0, potEmpty: false, emptied: [] };
  }
  const draw = drawPots(pots, person.owner, status === 'retired');
  const pay = payIn(person, at, year);
  const tax = pensionIncomeTax(pay.input, at.pension + draw.taxable);
  return {
    age,
    status,
    income: pay.takeHome + at.pension + draw.paid - tax,
    tax,
    potEmpty: draw.potEmpty,
    emptied: draw.emptied,
  };
}

const lumpSumsIn = (people: CashflowPerson[], year: number) =>
  people
    .flatMap((person) => person.lumpSums ?? [])
    .filter((lump) => lump.year === year)
    .reduce((sum, lump) => sum + lump.amount, 0);

type Household = {
  people: CashflowPerson[];
  retirementSpending: number;
  currentSpending: number | null;
  currentYear: number;
  pots: Pot[];
};

function spendingIn(household: Household, entries: CashflowEntry[]) {
  const working = entries.some((entry) => entry.status === 'working');
  const survivor =
    entries.some((entry) => entry.status === 'ended') &&
    entries.some((entry) => entry.status !== 'ended');
  const full = working
    ? household.currentSpending
    : household.retirementSpending;
  const share = survivor ? SURVIVOR_SPENDING_SHARE : 1;
  return { survivor, spending: full === null ? null : full * share };
}

function cashflowYear(
  household: Household,
  year: number
): Omit<CashflowRow, 'balance'> {
  const { people, pots, currentYear } = household;
  const timelines = people.map((p) => timelineIn(p, year, currentYear));
  passOnPots(
    pots,
    people.map((p, i) => ({ owner: p.owner, ...timelines[i] }))
  );
  const results = people.map((p, i) => personYear(p, timelines[i], year, pots));
  const entries = results.map(({ emptied: _, ...entry }) => entry);
  const total = entries.reduce((sum, entry) => sum + entry.income, 0);
  const lumpSum = lumpSumsIn(people, year);
  const { survivor, spending } = spendingIn(household, entries);
  const salariesKnown = entries.every(
    (entry, i) =>
      entry.status !== 'working' || people[i].salaryGross !== undefined
  );
  const known = spending !== null && salariesKnown;
  const stopped = entries.some((entry) => entry.status !== 'working');
  return {
    year,
    people: entries,
    total,
    lumpSum,
    spending,
    survivor,
    emptied: results.flatMap((result) => result.emptied),
    net: known ? total + lumpSum - spending : null,
    gap: stopped && known ? total - spending : null,
  };
}

/**
 * Household cashflow by calendar year, from the current year until the last
 * person's plan ends, in the price basis of the forecasts passed in. Ages
 * follow the forecast's timeline: today's age this year, one more each year
 * after. The household's current monthly spending applies while anyone is
 * working, retirement spending after. Pots are run down as they are drawn.
 */
export function buildCashflow(
  people: CashflowPerson[],
  retirementSpending: number,
  currentYear: number,
  currentMonthly?: number,
  startingSavings = 0
): CashflowRow[] {
  const last = Math.max(
    ...people.flatMap((person) =>
      person.forecast.forecast.map(
        (item) => currentYear + item.age - startAge(person)
      )
    )
  );
  const household: Household = {
    people,
    retirementSpending,
    currentSpending: currentMonthly === undefined ? null : currentMonthly * 12,
    currentYear,
    pots: startingPots(people),
  };
  const rows: CashflowRow[] = [];
  let balance: number | null = startingSavings;
  for (let year = currentYear; year <= last; year += 1) {
    const row = cashflowYear(household, year);
    balance = balance === null || row.net === null ? null : balance + row.net;
    rows.push({ ...row, balance });
  }
  return rows;
}

const situation = (row: CashflowRow) =>
  [
    ...row.people.map((entry) => entry.status),
    Math.round(row.total),
    row.spending,
    row.gap === null ? 'unknown' : row.gap >= 0,
  ].join('|');

/**
 * The first year anyone has stopped working, then each later year in which
 * who is working, combined income, spending or the verdict changes.
 */
export function incomeMilestones(rows: CashflowRow[]): CashflowRow[] {
  const stopped = rows.filter((row) =>
    row.people.some((entry) => entry.status !== 'working')
  );
  return stopped.filter(
    (row, i) => i === 0 || situation(row) !== situation(stopped[i - 1])
  );
}

import type { PensionForecastResponse, PensionLumpSum } from '../api';
import {
  pensionIncomeTax,
  takeHomePay,
  type PensionMethod,
} from './takeHomePay';
import { drawPots, passOnPots, startingPots, type Pot } from './pensionPots';
import { monthlyExpenses, type Budget } from './expenses';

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

/** The date the person reaches their planned retirement age. */
export function retirementDate(dob: string, retirementAge: number): Date {
  const [year, month, day] = dob.split('-').map(Number);
  return new Date(year + retirementAge, month - 1, day);
}

const birthYear = (person: CashflowPerson) =>
  retirementDate(person.forecast.dob, 0).getFullYear();

/**
 * The age the person turns in `year`, which is the forecast row that year uses.
 * Keying rows by the birthday rather than by the age on the day the page is
 * opened keeps them lined up with the retirement date above the table (#11568).
 */
const ageIn = (person: CashflowPerson, year: number) =>
  year - birthYear(person);

/** The day the State Pension starts, when the API gives the legislated date. */
function statePensionStart(person: CashflowPerson): Date | null {
  const date = person.forecast.state_pension_date;
  if (!date) return null;
  const [year, month, day] = date.split('-').map(Number);
  return new Date(year, month - 1, day);
}

/** The part of a calendar year still to come, and its share of the year. */
type YearWindow = { start: Date; end: Date; days: number; share: number };

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days between two midnights, so daylight saving cannot skew a part year. */
const daysBetween = (start: Date, end: Date) =>
  Math.round((end.getTime() - start.getTime()) / DAY_MS);

function yearWindow(year: number, today?: Date): YearWindow {
  const january = new Date(year, 0, 1);
  const end = new Date(year + 1, 0, 1);
  const start =
    today && today.getFullYear() === year
      ? new Date(year, today.getMonth(), today.getDate())
      : january;
  const days = daysBetween(january, end);
  return { start, end, days, share: daysBetween(start, end) / days };
}

/** The share of a year from `start` onwards, so a mid-year start pays a part year. */
function shareFrom(window: YearWindow, start: Date): number {
  const from = Math.max(window.start.getTime(), start.getTime());
  const days = daysBetween(new Date(from), window.end);
  return Math.max(0, Math.min(1, days / window.days));
}

function timelineIn(person: CashflowPerson, year: number) {
  const age = ageIn(person, year);
  const entry = person.forecast.forecast.find((item) => item.age === age);
  const status: CashflowStatus = !entry
    ? 'ended'
    : year >= birthYear(person) + person.forecast.retirement_age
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

function pensionIn(person: CashflowPerson, at: Timeline, window: YearWindow) {
  const annual = person.forecast.state_pension_annual ?? 0;
  const inSeries =
    at.age >= (person.forecast.state_pension_age ?? Infinity);
  const start = statePensionStart(person);
  // The series holds the State Pension from its whole-year age, along with any
  // defined benefit income. The API's date places it in the right year, and
  // pro-rates the year it starts in (#11571).
  const defined = Math.max(at.pension - (inSeries ? annual : 0), 0);
  const state =
    start === null
      ? (inSeries ? annual : 0) * window.share
      : annual * shareFrom(window, start);
  return defined * window.share + state;
}

function personYear(
  person: CashflowPerson,
  at: Timeline,
  year: number,
  pots: Pot[],
  window: YearWindow
): CashflowEntry & { emptied: string[] } {
  const { age, status } = at;
  if (status === 'ended') {
    return { age, status, income: 0, tax: 0, potEmpty: false, emptied: [] };
  }
  const draw = drawPots(pots, person.owner, status === 'retired', window.share);
  const pay = payIn(person, at, year);
  const pension = pensionIn(person, at, window);
  // Tax the part of a year at the whole year's rate, so its row stays in
  // proportion to the year it belongs to (#11568).
  const whole = window.share > 0 ? 1 / window.share : 0;
  const tax =
    pensionIncomeTax(pay.input, (pension + draw.taxable) * whole) *
    window.share;
  return {
    age,
    status,
    income: pay.takeHome * window.share + pension + draw.paid - tax,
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
  /** Current spending, a month at a time or as the budget whose lines can end. */
  current?: Budget | number;
  /** The day the table is built; the current year counts only the rest of it. */
  today?: Date;
  pots: Pot[];
};

/** What the household spends a year now, leaving out lines that have ended. */
function currentSpendingIn(household: Household, year: number): number | null {
  const { current } = household;
  if (current === undefined) return null;
  const monthly =
    typeof current === 'number' ? current : monthlyExpenses(current, year);
  return monthly === undefined ? null : monthly * 12;
}

function spendingIn(
  household: Household,
  entries: CashflowEntry[],
  window: YearWindow,
  year: number
) {
  const working = entries.some((entry) => entry.status === 'working');
  const survivor =
    entries.some((entry) => entry.status === 'ended') &&
    entries.some((entry) => entry.status !== 'ended');
  const full = working
    ? currentSpendingIn(household, year)
    : household.retirementSpending;
  const share = survivor ? SURVIVOR_SPENDING_SHARE : 1;
  return {
    survivor,
    spending:
      full === null ? null : full * share * window.share,
  };
}

function cashflowYear(
  household: Household,
  year: number
): Omit<CashflowRow, 'balance'> {
  const { people, pots } = household;
  const window = yearWindow(year, household.today);
  const timelines = people.map((p) => timelineIn(p, year));
  passOnPots(
    pots,
    people.map((p, i) => ({ owner: p.owner, ...timelines[i] }))
  );
  const results = people.map((p, i) =>
    personYear(p, timelines[i], year, pots, window)
  );
  const entries = results.map(({ emptied: _, ...entry }) => entry);
  const total = entries.reduce((sum, entry) => sum + entry.income, 0);
  const lumpSum = lumpSumsIn(people, year);
  const { survivor, spending } = spendingIn(household, entries, window, year);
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
 * person's plan ends, in the price basis of the forecasts passed in. A year's
 * age is the age the person turns in it, so the retirement row is the year of
 * the retirement date shown above the table. The household's current monthly
 * spending applies while anyone is working, retirement spending after. Pots
 * are run down as they are drawn.
 *
 * `current` is either a monthly figure or the budget it comes from; given the
 * budget, a line that ends in a year stops counting from the next one (#11569).
 *
 * `options.today` limits the current year to the part of it still to come, so
 * a December run does not add a whole year's income and spending to the
 * savings balance (#11568). Without it every row is a whole calendar year.
 */
export function buildCashflow(
  people: CashflowPerson[],
  retirementSpending: number,
  currentYear: number,
  current?: Budget | number,
  startingSavings = 0,
  options: { today?: Date } = {}
): CashflowRow[] {
  const last = Math.max(
    currentYear,
    ...people.flatMap((person) =>
      person.forecast.forecast.map(
        (item) => birthYear(person) + item.age
      )
    )
  );
  const household: Household = {
    people,
    retirementSpending,
    current,
    today: options.today,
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

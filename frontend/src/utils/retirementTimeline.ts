// The dated run-up to retirement for a saved plan (#12081).
//
// Nothing here applies a legal rule: the pension access date and State Pension
// date come from the forecast response (backend/common/pension.py), so the
// timeline cannot disagree with the forecast it sits under.

import type { Budget } from './expenses';
import { ageIn, retirementDate, type CashflowPerson } from './pensionCashflow';

/** A person's age in completed years and months. */
export type TimelineAge = {
  owner: string;
  name: string;
  years: number;
  months: number;
};

export type TimelineFact =
  | { kind: 'accessAge' }
  /** `accessDate` is set when the plan retires before the pot can be drawn. */
  | { kind: 'retirement'; accessDate?: string }
  | { kind: 'dbStart'; scheme: string; amount: number }
  | { kind: 'statePension' }
  | { kind: 'lumpSum'; label: string; amount: number }
  | {
      kind: 'lineStart' | 'lineEnd';
      label: string;
      amount: number;
      frequency: 'monthly' | 'yearly';
    };

export type TimelineEntry = TimelineFact & {
  /** Whose event it is; null for a line of the household budget. */
  owner: string | null;
  year: number;
  /** `YYYY-MM-DD`; absent when the plan records only the year. */
  date?: string;
  /** The date, or where in its year an entry with only a year falls. */
  sortKey: string;
  /** The ages on `date`, or the ages reached during `year`. */
  ages: TimelineAge[];
  /** True once `date` is before today. */
  passed: boolean;
};

const pad = (value: number) => String(value).padStart(2, '0');

const isoDate = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/**
 * Completed years and months on `iso`. A month counts once its day is reached,
 * or at the end of a month too short to hold that day.
 */
export function ageAt(
  dob: string,
  iso: string
): { years: number; months: number } {
  const [birthYear, birthMonth, birthDay] = dob.split('-').map(Number);
  const [year, month, day] = iso.split('-').map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  let months = (year - birthYear) * 12 + month - birthMonth;
  if (day < Math.min(birthDay, lastDay)) months -= 1;
  return { years: Math.floor(months / 12), months: months % 12 };
}

function datedEntry(
  person: CashflowPerson,
  fact: TimelineFact,
  date: string,
  today: string
): TimelineEntry {
  const { owner, name, forecast } = person;
  return {
    ...fact,
    owner,
    year: Number(date.slice(0, 4)),
    date,
    sortKey: date,
    ages: [{ owner, name, ...ageAt(forecast.dob, date) }],
    passed: date < today,
  };
}

function yearEntry(
  fact: TimelineFact,
  year: number,
  monthDay: '01-01' | '12-31',
  owner: string | null,
  people: CashflowPerson[]
): TimelineEntry {
  return {
    ...fact,
    owner,
    year,
    sortKey: `${year}-${monthDay}`,
    // With no day to go on, the age is the one turned during the year, even
    // before this year's birthday: the age on the cashflow table's row.
    ages: people
      .filter((person) => person.forecast.dob)
      .map((person) => ({
        owner: person.owner,
        name: person.name,
        years: ageIn(person, year),
        months: 0,
      })),
    // Years before this one are dropped, and with no day none left is past.
    passed: false,
  };
}

/** One person's access age, retirement, pension starts and State Pension. */
function personEntries(person: CashflowPerson, today: string): TimelineEntry[] {
  const { forecast } = person;
  const { dob } = forecast;
  if (!dob) return [];
  const entry = (fact: TimelineFact, date: string) =>
    datedEntry(person, fact, date, today);
  const birthdayAt = (age: number) => isoDate(retirementDate(dob, age));
  const access = forecast.pension_access_date;
  const retires = birthdayAt(forecast.retirement_age);

  return [
    ...(access ? [entry({ kind: 'accessAge' }, access)] : []),
    entry(
      {
        kind: 'retirement',
        accessDate: access && retires < access ? access : undefined,
      },
      retires
    ),
    ...(person.dbPensions ?? []).map((scheme) =>
      entry(
        {
          kind: 'dbStart',
          scheme: scheme.name,
          amount: scheme.annual_income_gbp,
        },
        birthdayAt(scheme.normal_retirement_age)
      )
    ),
    ...(forecast.state_pension_date
      ? [entry({ kind: 'statePension' }, forecast.state_pension_date)]
      : []),
  ];
}

/** Lump sums still to come; the cashflow ignores those of earlier years. */
function lumpSumEntries(
  person: CashflowPerson,
  thisYear: number
): TimelineEntry[] {
  return (person.lumpSums ?? [])
    .filter((lump) => lump.year >= thisYear && lump.amount > 0)
    .map((lump) =>
      yearEntry(
        { kind: 'lumpSum', label: lump.label, amount: lump.amount },
        lump.year,
        '01-01',
        person.owner,
        [person]
      )
    );
}

/** Household budget lines that have a start or end year still to come. */
function budgetEntries(
  people: CashflowPerson[],
  budget: Budget | undefined,
  thisYear: number
): TimelineEntry[] {
  return (budget?.expense_items ?? []).flatMap((item) => {
    const { label, amount, frequency } = item;
    const entry = (
      kind: 'lineStart' | 'lineEnd',
      year: number | null | undefined,
      monthDay: '01-01' | '12-31'
    ) =>
      year != null && year >= thisYear
        ? [
            yearEntry(
              { kind, label, amount, frequency },
              year,
              monthDay,
              null,
              people
            ),
          ]
        : [];
    // A line counts through the whole of its end year.
    return [
      ...entry('lineStart', item.start_year, '01-01'),
      ...entry('lineEnd', item.end_year, '12-31'),
    ];
  });
}

/**
 * Every dated event in the plan, earliest first. Dates before `today` are kept
 * for a person's own milestones and marked `passed`.
 */
export function retirementTimeline(
  people: CashflowPerson[],
  budget: Budget | undefined,
  today: Date
): TimelineEntry[] {
  const todayIso = isoDate(today);
  const thisYear = today.getFullYear();
  return [
    ...people.flatMap((person) => personEntries(person, todayIso)),
    ...people.flatMap((person) => lumpSumEntries(person, thisYear)),
    ...budgetEntries(people, budget, thisYear),
  ].sort((a, b) => a.sortKey.localeCompare(b.sortKey));
}

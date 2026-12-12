import { DEFAULT_DRAWDOWN, type Drawdown } from './drawdown';
import type { Budget } from './expenses';
import type { IsaSavings } from './isaSavings';
import {
  agesIn,
  retirementDate,
  savingsOutlook,
  type CashflowPerson,
  type CashflowRow,
} from './pensionCashflow';
import { planRows } from './savedPlan';

/** The share of spending the "lower" and "higher" what-ifs move by. */
export const SPENDING_CHANGE = 0.1;
/** The share of every pension pot the market-fall what-if takes away. */
export const POT_FALL = 0.3;
/** The later plan-until ages the longevity what-ifs try. */
export const LONGER_PLAN_AGES = [95, 100];

/** What the plan's cashflow is built from. A what-if changes one part of it. */
export type WhatIfPlan = {
  people: CashflowPerson[];
  targetAnnual: number;
  budget?: Budget;
  isas: IsaSavings;
  drawdown?: Drawdown;
  /** Yearly growth of savings; omitted, they are held flat in today's money. */
  savingsGrowthPct?: number;
};

/** The savings verdict of one cashflow, as the comparison words it. */
export type WhatIfOutcome = {
  /** Null when savings never run out; undefined when the balance is unknown. */
  runOutYear: number | null | undefined;
  /**
   * Run out: the lowest savings balance. Otherwise the least in savings and
   * drawable pension pots together from the first retirement (#12119), and
   * null when that is never less than in the first year (#12184).
   */
  lowest: number | null;
  /** Savings and pension pots left at the end of the plan. */
  left: number | null;
  /** First year savings are drawn down to nothing; null when never. */
  usedUpYear: number | null;
  thin: boolean;
  /** Everyone's ages in the run-out year. */
  ages: string;
};

/**
 * The same cashflow the verdict is read from, optionally spending more or less,
 * or with the pots falling at retirement.
 */
export function whatIfCashflow(
  plan: WhatIfPlan,
  today: Date,
  spendingFactor?: number,
  retirementPotFactor?: number
): CashflowRow[] {
  return planRows(
    { ...plan, drawdown: plan.drawdown ?? DEFAULT_DRAWDOWN },
    today,
    spendingFactor,
    retirementPotFactor
  ).rows;
}

export function whatIfOutcome(
  people: CashflowPerson[],
  rows: CashflowRow[]
): WhatIfOutcome {
  const outlook = savingsOutlook(rows);
  if (!outlook) {
    return {
      runOutYear: undefined,
      lowest: null,
      left: null,
      usedUpYear: null,
      thin: false,
      ages: '',
    };
  }
  const { runOutYear, lowestMoney, end } = outlook;
  const leastDrawable = lowestMoney
    ? lowestMoney.savings + lowestMoney.pots
    : null;
  return {
    runOutYear,
    lowest: runOutYear === null ? leastDrawable : outlook.lowest.balance,
    left: end.savings + end.pots + end.locked,
    usedUpYear: outlook.usedUpYear,
    thin: outlook.thin,
    ages: runOutYear === null ? '' : agesIn(people, runOutYear),
  };
}

/**
 * The same people, with one of them also earning `amount` a year for `years`
 * years from the year they retire, or from this year if they already have
 * (#12127). Taxed like any earnings line; nothing is paid into the pot.
 */
export function withPartTimeWork(
  people: CashflowPerson[],
  index: number,
  work: { label: string; amount: number; years: number },
  today: Date
): CashflowPerson[] {
  return people.map((person, i) => {
    if (i !== index) return person;
    const { dob, retirement_age } = person.forecast;
    const start = Math.max(
      today.getFullYear(),
      retirementDate(dob, retirement_age).getFullYear()
    );
    const line = {
      label: work.label,
      amount: work.amount,
      type: 'earnings' as const,
      start_year: start,
      end_year: start + work.years - 1,
    };
    return { ...person, otherIncome: [...(person.otherIncome ?? []), line] };
  });
}

/**
 * Whether a cashflow lasts to the end of the plan; null when the balance is
 * unknown. The one definition behind the headroom figures: it reads the same
 * outcome as the what-if lines, so a change to the verdict carries through.
 */
export function planLasts(
  people: CashflowPerson[],
  rows: CashflowRow[]
): boolean | null {
  const { runOutYear } = whatIfOutcome(people, rows);
  return runOutYear === undefined ? null : runOutYear === null;
}

/** No further than this many times the plan's spending is searched. */
const MOST_SPENDING_FACTOR = 11;

export type SpendingHeadroom = {
  /**
   * `edge`: lasts at `monthlyChange` and not at £1 a month more.
   * `beyond`: still lasts at `monthlyChange`, the most tried.
   * `never`: does not last even with no spending.
   */
  kind: 'edge' | 'beyond' | 'never';
  /** Pounds a month against the plan's spending in `year`; negative is less. */
  monthlyChange: number;
  /** The plan's own monthly spending that the change is measured against. */
  monthly: number;
  /** The first full retired year; null when the plan has none to measure. */
  year: number | null;
};

/** Monthly spending in the first full year with nobody working. */
function retiredSpending(
  plan: WhatIfPlan,
  rows: CashflowRow[],
  today: Date
): { monthly: number; year: number | null } {
  const row = rows.find(
    (item) =>
      item.year > today.getFullYear() &&
      !item.survivor &&
      item.people.every((entry) => entry.status !== 'working')
  );
  return row?.spending
    ? { monthly: row.spending / 12, year: row.year }
    : { monthly: plan.targetAnnual / 12, year: null };
}

/**
 * The most spending at which the plan still lasts, found by bisecting on the
 * what-if spending factor in steps of £1 a month. Every year's spending moves
 * by the same share, as in the "lower" and "higher" what-ifs. Null when the
 * balance is unknown or there is no spending to change.
 */
export function spendingHeadroom(
  plan: WhatIfPlan,
  today: Date
): SpendingHeadroom | null {
  const rows = whatIfCashflow(plan, today);
  const now = planLasts(plan.people, rows);
  const basis = retiredSpending(plan, rows, today);
  if (now === null || basis.monthly <= 0) return null;
  const lasts = (change: number) =>
    planLasts(
      plan.people,
      whatIfCashflow(plan, today, 1 + change / basis.monthly)
    ) === true;
  const none = -Math.floor(basis.monthly);
  let low = now ? 0 : none;
  let high = now ? Math.ceil(basis.monthly) : 0;
  if (!now && !lasts(none)) {
    return { kind: 'never', monthlyChange: none, ...basis };
  }
  const most = basis.monthly * (MOST_SPENDING_FACTOR - 1);
  while (now && lasts(high)) {
    if (high >= most) {
      return { kind: 'beyond', monthlyChange: high, ...basis };
    }
    low = high;
    high *= 2;
  }
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (lasts(middle)) low = middle;
    else high = middle;
  }
  return { kind: 'edge', monthlyChange: low, ...basis };
}

export type EarliestAge =
  /** Lasts at `age`; does not at `age - 1`. */
  | { kind: 'earliest'; age: number }
  /** Lasts even at `age`, the youngest that can be tried. */
  | { kind: 'youngest'; age: number }
  /** Lasts at no age up to `age`. */
  | { kind: 'none'; age: number }
  | { kind: 'unknown' };

/** No later retirement age than this is tried. */
export const OLDEST_AGE_TRIED = 75;

/**
 * The earliest retirement age at which the plan lasts, stepping a year at a
 * time from the plan's own age: down while it lasts, otherwise up until it does.
 * The oldest age is tried before stepping up, so a plan that lasts at no age
 * does not forecast every one of them.
 */
export async function earliestLastingAge(
  planAge: number,
  youngest: number,
  oldest: number,
  lastsAt: (age: number) => Promise<boolean | null>
): Promise<EarliestAge> {
  const start = await lastsAt(planAge);
  if (start === null) return { kind: 'unknown' };
  if (start) {
    for (let age = planAge - 1; age >= youngest; age -= 1) {
      const lasts = await lastsAt(age);
      if (lasts === null) return { kind: 'unknown' };
      if (!lasts) return { kind: 'earliest', age: age + 1 };
    }
    return { kind: 'youngest', age: Math.min(planAge, youngest) };
  }
  const last = Math.max(planAge, Math.min(oldest, OLDEST_AGE_TRIED));
  const ever = last > planAge ? await lastsAt(last) : false;
  if (ever === null) return { kind: 'unknown' };
  if (!ever) return { kind: 'none', age: last };
  for (let age = planAge + 1; age < last; age += 1) {
    const lasts = await lastsAt(age);
    if (lasts === null) return { kind: 'unknown' };
    if (lasts) return { kind: 'earliest', age };
  }
  return { kind: 'earliest', age: last };
}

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
  lowest: number | null;
  thin: boolean;
  /** Everyone's ages in the run-out year. */
  ages: string;
};

/** The same cashflow the verdict is read from, optionally spending more or less. */
export function whatIfCashflow(
  plan: WhatIfPlan,
  today: Date,
  spendingFactor?: number
): CashflowRow[] {
  return planRows(
    { ...plan, drawdown: plan.drawdown ?? DEFAULT_DRAWDOWN },
    today,
    spendingFactor
  ).rows;
}

export function whatIfOutcome(
  people: CashflowPerson[],
  rows: CashflowRow[]
): WhatIfOutcome {
  const outlook = savingsOutlook(rows);
  return {
    runOutYear: outlook ? outlook.runOutYear : undefined,
    lowest: outlook ? outlook.lowest.balance : null,
    thin: outlook?.thin ?? false,
    ages: outlook?.runOutYear ? agesIn(people, outlook.runOutYear) : '',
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

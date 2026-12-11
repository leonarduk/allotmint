import { DEFAULT_DRAWDOWN, type Drawdown } from './drawdown';
import type { Budget } from './expenses';
import type { IsaSavings } from './isaSavings';
import {
  agesIn,
  buildCashflow,
  savingsOutlook,
  type CashflowPerson,
  type CashflowRow,
} from './pensionCashflow';

/** The share of spending the "lower" and "higher" what-ifs move by. */
export const SPENDING_CHANGE = 0.1;

/** What the plan's cashflow is built from. A what-if changes one part of it. */
export type WhatIfPlan = {
  people: CashflowPerson[];
  targetAnnual: number;
  budget?: Budget;
  isas: IsaSavings;
  drawdown?: Drawdown;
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
  return buildCashflow(
    plan.people,
    plan.targetAnnual,
    today.getFullYear(),
    plan.budget,
    'total' in plan.isas ? plan.isas.total : 0,
    { today, drawdown: plan.drawdown ?? DEFAULT_DRAWDOWN, spendingFactor }
  );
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

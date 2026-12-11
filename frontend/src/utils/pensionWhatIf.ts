import { DEFAULT_DRAWDOWN, type Drawdown } from './drawdown';
import type { Budget } from './expenses';
import type { IsaSavings } from './isaSavings';
import {
  agesIn,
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

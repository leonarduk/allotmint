import type { PensionExpenseItem, PensionForecastSettings } from '../api';
import { DEFAULT_MONTHLY_SPENDING } from './pensionDefaults';

export const MAX_EXPENSE_ITEMS = 50;

export type Budget = Pick<
  PensionForecastSettings,
  'current_expenses_monthly' | 'expense_items'
>;

/**
 * The one budget a household shares: the selected owner's, or their partner's
 * when the owner has none. A bare zero gives way to a partner's spending: it
 * was how someone recorded that the other covers it all, when budgets were per
 * person. Changes are saved to both, so it reads the same whichever of them is
 * selected.
 */
export function householdBudget(
  own: PensionForecastSettings,
  partner: PensionForecastSettings = {}
): Budget {
  const total = monthlyExpenses(own);
  const useOwn =
    total !== undefined && (total > 0 || !monthlyExpenses(partner));
  const source = useOwn ? own : partner;
  return {
    current_expenses_monthly: source.current_expenses_monthly,
    expense_items: source.expense_items,
  };
}

/**
 * Current spending a month: the budget's line items when there are any, with
 * yearly costs spread over twelve months, otherwise the single figure entered.
 *
 * Give ``year`` to leave out line items that have not started or have ended by
 * then, which is what the cashflow table does so a mortgage payment stops when
 * the mortgage does (#11569). Without it every line counts, which is what the
 * budget form shows.
 */
export function monthlyExpenses(
  settings: PensionForecastSettings,
  year?: number
): number | undefined {
  const items = settings.expense_items;
  if (!items?.length) return settings.current_expenses_monthly;
  const total = items.reduce((sum, item) => sum + lineMonthly(item, year), 0);
  return Math.round(total * 100) / 100;
}

/** True while a line is being paid: from its start year until after its end year. */
export function expenseItemActive(
  item: PensionExpenseItem,
  year: number
): boolean {
  if (item.start_year != null && year < item.start_year) return false;
  if (item.end_year != null && year > item.end_year) return false;
  return true;
}

/** One line's cost a month, or nothing before it starts or once it has ended. */
function lineMonthly(item: PensionExpenseItem, year?: number): number {
  if (year !== undefined && !expenseItemActive(item, year)) return 0;
  return item.frequency === 'yearly' ? item.amount / 12 : item.amount;
}

/** A line's cost for a whole year, as the year download lists it. */
export function expenseItemAnnual(
  item: PensionExpenseItem,
  year: number
): number {
  if (!expenseItemActive(item, year)) return 0;
  return item.frequency === 'yearly' ? item.amount : item.amount * 12;
}

/**
 * Retirement spending a month: the figure saved on the page, otherwise the
 * household budget already entered, so the forecast starts from what the
 * household actually spends rather than an invented default. A bare zero budget
 * is "not entered" (see householdBudget) rather than a plan to spend nothing,
 * and the slider works in whole pounds.
 */
export function retirementMonthlySpending(
  budget: Budget,
  saved: number | undefined
): number {
  const budgetMonthly = monthlyExpenses(budget);
  // A budget kept as line items is what the household actually spends, so it
  // sets retirement spending in every year, including the years after work
  // ends. A saved figure only fills in for a budget without lines.
  if (budget.expense_items?.length && budgetMonthly && budgetMonthly > 0) {
    return Math.round(budgetMonthly);
  }
  if (saved !== undefined) return saved;
  return budgetMonthly && budgetMonthly > 0
    ? Math.round(budgetMonthly)
    : DEFAULT_MONTHLY_SPENDING;
}

// A budget line names no mortgage, so it is recognised by its label in the
// app's languages. Cover bought alongside a mortgage outlives it, so is left out.
const MORTGAGE_LABEL = /mortgage|hypoth|hipoteca|mutuo/i;
const MORTGAGE_COVER = /insur|protect|assur|versicher|seguro|assicura/i;

/** Mortgage lines that go on being paid after the year the loan is repaid. */
export function mortgageLinesAfter(
  items: PensionExpenseItem[] = [],
  clearYear: number
): PensionExpenseItem[] {
  return items.filter(
    (item) =>
      MORTGAGE_LABEL.test(item.label) &&
      !MORTGAGE_COVER.test(item.label) &&
      (item.end_year == null || item.end_year > clearYear)
  );
}

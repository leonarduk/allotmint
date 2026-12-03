import type { PensionForecastSettings } from '../api';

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
 */
export function monthlyExpenses(
  settings: PensionForecastSettings
): number | undefined {
  const items = settings.expense_items;
  if (!items?.length) return settings.current_expenses_monthly;
  const total = items.reduce(
    (sum, item) =>
      sum + (item.frequency === 'yearly' ? item.amount / 12 : item.amount),
    0
  );
  return Math.round(total * 100) / 100;
}

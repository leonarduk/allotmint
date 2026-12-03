import type { PensionForecastSettings } from '../api';

export const MAX_EXPENSE_ITEMS = 50;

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

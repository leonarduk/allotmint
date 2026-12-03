import { describe, expect, it } from 'vitest';

import { monthlyExpenses } from '@/utils/expenses';

describe('monthlyExpenses', () => {
  it('uses the single figure when there are no line items', () => {
    expect(monthlyExpenses({ current_expenses_monthly: 1800 })).toBe(1800);
    expect(monthlyExpenses({})).toBeUndefined();
  });

  it('totals line items, spreading yearly costs over the year', () => {
    expect(
      monthlyExpenses({
        current_expenses_monthly: 1800,
        expense_items: [
          { label: 'rent', amount: 1000, frequency: 'monthly' },
          { label: 'insurance', amount: 500, frequency: 'yearly' },
        ],
      })
    ).toBe(1041.67);
  });
});

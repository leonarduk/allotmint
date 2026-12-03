import { describe, expect, it } from 'vitest';

import { householdBudget, monthlyExpenses } from '@/utils/expenses';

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

describe('householdBudget', () => {
  const items = [
    { label: 'rent', amount: 1000, frequency: 'monthly' as const },
  ];

  it("prefers the owner's spending, even when the partner's differs", () => {
    expect(
      householdBudget(
        { current_expenses_monthly: 900 },
        { expense_items: items }
      )
    ).toEqual({ current_expenses_monthly: 900 });
  });

  it("takes the owner's lines over a figure the partner saved", () => {
    expect(
      householdBudget(
        { expense_items: items },
        { current_expenses_monthly: 1800 }
      )
    ).toEqual({ expense_items: items });
  });

  it("takes the partner's when the owner has nothing or only a zero", () => {
    for (const own of [{}, { current_expenses_monthly: 0 }]) {
      expect(householdBudget(own, { expense_items: items })).toEqual({
        expense_items: items,
      });
    }
  });

  it("keeps the owner's zero when the partner has no spending either", () => {
    expect(householdBudget({ current_expenses_monthly: 0 }, {})).toEqual({
      current_expenses_monthly: 0,
    });
  });
});

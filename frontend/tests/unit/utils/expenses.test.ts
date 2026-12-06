import { describe, expect, it } from 'vitest';

import {
  householdBudget,
  monthlyExpenses,
  retirementMonthlySpending,
} from '@/utils/expenses';
import { DEFAULT_MONTHLY_SPENDING } from '@/utils/pensionDefaults';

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

  // #11569: a line can end in a chosen year, so a mortgage stops when it is
  // paid off instead of going on until the plan ends.
  it('leaves out a line from the year after the one it ends in', () => {
    const budget = {
      expense_items: [
        {
          label: 'mortgage',
          amount: 900,
          frequency: 'monthly' as const,
          end_year: 2035,
        },
        { label: 'rent', amount: 500, frequency: 'monthly' as const },
      ],
    };

    expect(monthlyExpenses(budget)).toBe(1400);
    expect(monthlyExpenses(budget, 2035)).toBe(1400);
    expect(monthlyExpenses(budget, 2036)).toBe(500);
  });

  it('spreads a yearly line that has ended over nothing', () => {
    expect(
      monthlyExpenses(
        {
          expense_items: [
            {
              label: 'school fees',
              amount: 1200,
              frequency: 'yearly',
              end_year: 2030,
            },
          ],
        },
        2031
      )
    ).toBe(0);
  });

  // A line can also start later, so school fees are not paid before they begin.
  it('leaves out a line until the year it starts', () => {
    const budget = {
      expense_items: [
        {
          label: 'school fees',
          amount: 600,
          frequency: 'monthly' as const,
          start_year: 2030,
        },
        { label: 'rent', amount: 500, frequency: 'monthly' as const },
      ],
    };

    expect(monthlyExpenses(budget)).toBe(1100);
    expect(monthlyExpenses(budget, 2029)).toBe(500);
    expect(monthlyExpenses(budget, 2030)).toBe(1100);
  });

  it('counts a line between the years it starts and ends', () => {
    const budget = {
      expense_items: [
        {
          label: 'school fees',
          amount: 600,
          frequency: 'monthly' as const,
          start_year: 2030,
          end_year: 2032,
        },
      ],
    };

    expect(monthlyExpenses(budget, 2029)).toBe(0);
    expect(monthlyExpenses(budget, 2030)).toBe(600);
    expect(monthlyExpenses(budget, 2032)).toBe(600);
    expect(monthlyExpenses(budget, 2033)).toBe(0);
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

  // The partner's single figure loses outright: it is neither returned nor
  // merged in, and saving a line edit drops it for both people.
  it("prefers the owner's expense_items over the partner's current_expenses_monthly", () => {
    const own = { expense_items: items };
    const partner = { current_expenses_monthly: 1800 };

    const budget = householdBudget(own, partner);

    expect(budget.expense_items).toEqual(items);
    expect(budget.current_expenses_monthly).toBeUndefined();

    // Mirrors PensionForecast's updateBudget: `{ ...budget, ...patch }` is
    // written to both the owner and the partner.
    const edited = [{ ...items[0], amount: 1100 }];
    const saved = { ...budget, ...{ expense_items: edited } };

    expect(saved).toEqual({
      expense_items: edited,
      current_expenses_monthly: undefined,
    });
    expect(saved.current_expenses_monthly).toBeUndefined();
    expect(Object.values(saved)).not.toContain(1800);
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

describe('retirementMonthlySpending', () => {
  it('keeps a figure saved on the page over the budget', () => {
    expect(
      retirementMonthlySpending({ current_expenses_monthly: 1850 }, 2500)
    ).toBe(2500);
  });

  it('starts from the household budget when nothing is saved', () => {
    expect(retirementMonthlySpending({ current_expenses_monthly: 1850 })).toBe(
      1850
    );
  });

  it('rounds a budget with pence to whole pounds', () => {
    expect(
      retirementMonthlySpending({
        expense_items: [
          { label: 'insurance', amount: 500, frequency: 'yearly' },
          { label: 'rent', amount: 1341, frequency: 'monthly' },
        ],
      })
    ).toBe(1383);
  });

  it('falls back to the page default when no budget is entered', () => {
    for (const budget of [{}, { current_expenses_monthly: 0 }]) {
      expect(retirementMonthlySpending(budget)).toBe(DEFAULT_MONTHLY_SPENDING);
    }
  });
});

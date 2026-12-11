import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import HouseholdSavingsSnapshot from '../../../src/components/HouseholdSavingsSnapshot';
import { monthlyExpenses } from '../../../src/utils/expenses';

const person = {
  id: 'a',
  name: 'Alex',
  failed: false,
  pensionTotal: 50000,
  snapshot: {
    savingsTotal: 12000,
    pensionLines: [],
    savingsLines: [],
    unvalued: [],
  },
};
const money = (v: number) => `£${Math.round(v)}`;
const accounts = [
  {
    account_type: 'isa',
    currency: 'GBP',
    value_estimate_gbp: 12000,
    holdings: [
      {
        ticker: 'AAA.L',
        name: 'AAA',
        units: 1,
        acquired_date: '',
        market_value_gbp: 12000,
        last_price_date: '2026-09-16',
      },
    ],
  },
];

// Invented budget: a mortgage line ends before retirement.
const budget = {
  expense_items: [
    { id: '1', label: 'Food', amount: 600, frequency: 'monthly' as const },
    {
      id: '2',
      label: 'Mortgage',
      amount: 400,
      frequency: 'monthly' as const,
      end_year: 2030,
    },
  ],
};

describe('HouseholdSavingsSnapshot runway basis', () => {
  it('explains lower projected spending when a budget line has ended', () => {
    const monthlyBudget = monthlyExpenses(budget as never);
    const later = monthlyExpenses(budget as never, 2035)!;
    render(
      <HouseholdSavingsSnapshot
        people={[person as never]}
        accounts={[]}
        monthlyBudget={monthlyBudget}
        retirementSpending={{ monthly: later, year: 2035 }}
        formatMoney={money}
      />
    );
    expect(screen.getByText(/current monthly spending of £1000/)).toBeTruthy();
    expect(screen.getByText(/first retired year \(2035\)/)).toBeTruthy();
    expect(screen.getByText(/£600 a month/)).toBeTruthy();
  });

  it('does not call the runway cautious when later lines raise spending', () => {
    render(
      <HouseholdSavingsSnapshot
        people={[person as never]}
        accounts={[]}
        monthlyBudget={600}
        retirementSpending={{ monthly: 900, year: 2035 }}
        formatMoney={money}
      />
    );
    expect(screen.getByText(/£900 a month/)).toHaveTextContent(
      'would not last as long'
    );
    expect(screen.queryByText(/cautious case/)).toBeNull();
  });

  it('adds nothing when retirement spending is unchanged', () => {
    render(
      <HouseholdSavingsSnapshot
        people={[person as never]}
        accounts={[]}
        monthlyBudget={1000}
        retirementSpending={{ monthly: 1000, year: 2035 }}
        formatMoney={money}
      />
    );
    expect(screen.queryByText(/first retired year/)).toBeNull();
  });
});

describe('HouseholdSavingsSnapshot price basis', () => {
  it('dates the stored prices once, with no note about other pages (#12074)', () => {
    render(
      <HouseholdSavingsSnapshot
        people={[person as never]}
        accounts={accounts}
        monthlyBudget={1000}
        formatMoney={money}
      />
    );
    const date = new Date('2026-09-16T00:00:00Z').toLocaleDateString(
      undefined,
      {
        dateStyle: 'medium',
        timeZone: 'UTC',
      }
    );
    expect(screen.getByTestId('price-timestamps').textContent).toBe(
      `Prices: stored closing prices, latest dated ${date}.`
    );
    expect(screen.queryByText(/Dashboard/)).toBeNull();
  });
});

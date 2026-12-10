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
        monthlyBudget={1000}
        retirementSpending={{ monthly: 1000, year: 2035 }}
        formatMoney={money}
      />
    );
    expect(screen.queryByText(/first retired year/)).toBeNull();
  });
});

describe('HouseholdSavingsSnapshot price basis', () => {
  it('says which prices the grand total uses (#11963)', () => {
    render(
      <HouseholdSavingsSnapshot
        people={[person as never]}
        monthlyBudget={1000}
        formatMoney={money}
      />
    );
    expect(
      screen.getByText(/latest stored closing prices/)
    ).toBeInTheDocument();
  });
});

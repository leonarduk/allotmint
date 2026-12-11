import { fireEvent, render, screen } from '@testing-library/react';
import { cloneElement, type ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import CombinedPensionCashflow from '@/components/CombinedPensionCashflow';
import ForecastIncomeChart from '@/components/ForecastIncomeChart';
import type { CashflowPerson } from '@/utils/pensionCashflow';

// jsdom gives the container no size, so the charts are handed one.
vi.mock('recharts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('recharts')>()),
  ResponsiveContainer: ({ children }: { children: ReactElement }) =>
    cloneElement(children, { width: 800, height: 300 } as object),
}));

const money = (value: number) => `£${value.toFixed(2)}`;

const alex = {
  owner: 'alex',
  name: 'Alex',
  contributionAnnual: 0,
  pensionMethod: 'net_pay',
  forecast: {
    dob: '1966-06-15',
    retirement_age: 60,
    current_age: 60,
    state_pension_age: 67,
    projected_pot_gbp: 400000,
    pension_pot_gbp: 400000,
    investment_growth_pct: 3,
    inflation_pct: 2,
    retirement_income_breakdown: { defined_contribution_annual: 20000 },
    forecast: Array.from({ length: 20 }, (_, i) => ({
      age: 60 + i,
      income: 0,
    })),
  },
} as unknown as CashflowPerson;

/** The chart with this name, which must also carry a text summary. */
function chart(name: string) {
  const svg = screen.getByRole('application', { name });
  const id = svg.getAttribute('aria-describedby') as string;
  expect(document.getElementById(id)?.textContent).toMatch(/£\d/);
  return svg;
}

describe('Pension Forecast charts (#12128)', () => {
  it('names and summarises the cashflow charts and links their table', () => {
    render(
      <CombinedPensionCashflow
        people={[alex]}
        targetAnnual={30000}
        isas={{ total: 50000 }}
        formatMoney={money}
      />
    );
    chart('Household money coming in and spending by year');
    chart('Pension withdrawals and savings used');
    const pots = chart('Pension pots and savings left');
    expect(pots.textContent).toMatch(/£\d+(\.\d+)?K/i);

    const links = screen.getAllByRole('link', { name: 'View as table' });
    expect(links).toHaveLength(3);
    const table = document.querySelector(links[0].getAttribute('href')!);
    // Following the link would leave the page, so it moves focus instead.
    expect(fireEvent.click(links[0])).toBe(false);
    expect(table).toHaveFocus();
    // The compact table hides the chart figures until asked for them (#12125).
    expect(table).toHaveTextContent("Alex's pension pot");
  });

  it('names the income chart and gives its rows as a table', () => {
    render(
      <ForecastIncomeChart
        data={[
          { age: 60, income: 0, pot_income: 18000 },
          { age: 67, income: 11000, pot_income: 18000 },
        ]}
        formatMoney={money}
      />
    );
    chart('Yearly retirement income by age');
    expect(screen.getByText('View as table')).toBeInTheDocument();
    expect(
      screen.getByRole('rowheader', { name: '67', hidden: true })
    ).toBeInTheDocument();
  });
});

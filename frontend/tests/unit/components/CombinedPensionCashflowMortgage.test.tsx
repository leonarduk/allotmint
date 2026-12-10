import '@/setupTests';
import { render, waitFor } from '@testing-library/react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { createInstance } from 'i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as api from '@/api';
import CombinedPensionCashflow from '@/components/CombinedPensionCashflow';
import en from '@/locales/en/translation.json';
import type { Budget } from '@/utils/expenses';
import type { CashflowPerson } from '@/utils/pensionCashflow';

vi.mock('@/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api')>()),
  getMortgageProjection: vi.fn(),
}));

const year = new Date().getFullYear();

function person(owner: string, name: string, inflation = 0): CashflowPerson {
  return {
    owner,
    name,
    contributionAnnual: 0,
    pensionMethod: 'net_pay',
    forecast: {
      dob: `${year - 60}-06-15`,
      retirement_age: 60,
      current_age: 60,
      state_pension_age: 67,
      projected_pot_gbp: 100000,
      pension_pot_gbp: 0,
      earliest_retirement_age: null,
      investment_growth_pct: 3,
      inflation_pct: inflation,
      retirement_income_breakdown: { defined_contribution_annual: 5000 },
      forecast: Array.from({ length: 31 }, (_, i) => ({
        age: 60 + i,
        income: 0,
      })),
    },
  } as unknown as CashflowPerson;
}

function view(people: CashflowPerson[], budget?: Budget) {
  const i18n = createInstance();
  i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  return render(
    <I18nextProvider i18n={i18n}>
      <CombinedPensionCashflow
        people={people}
        targetAnnual={30000}
        budget={budget}
        isas={{ total: 0 }}
        formatMoney={(value) => `£${value.toFixed(0)}`}
      />
    </I18nextProvider>
  );
}

const projection = (balances: number[]) => ({
  series: balances.map((balance_gbp, i) => ({ year: year + i, balance_gbp })),
  mortgage_count: 1,
  oldest_balance_date: '2026-11-01',
  rates: [
    { lender: 'Example Bank', rate_pct: 4.5, rate_type: 'fixed' as const },
  ],
});

beforeEach(() => vi.clearAllMocks());

describe('mortgage line on the pension pots and savings chart', () => {
  it('asks for the owners in view up to the last chart year', async () => {
    vi.mocked(api.getMortgageProjection).mockResolvedValue(projection([]));
    view([person('alex', 'Alex'), person('lucy', 'Lucy')]);
    await waitFor(() =>
      expect(api.getMortgageProjection).toHaveBeenCalledWith(
        ['alex', 'lucy'],
        year + 30
      )
    );
  });

  it('states where the balance clears and that rates are as recorded', async () => {
    vi.mocked(api.getMortgageProjection).mockResolvedValue(
      projection([90000, 60000, 30000, 0, 0])
    );
    const { container } = view([person('alex', 'Alex')]);
    await waitFor(() =>
      expect(container.textContent).toContain(
        `Mortgage still owed: £90000 in ${year}, reaching £0 in ${year + 3}.`
      )
    );
    expect(container.textContent).toContain(
      'Interest rates are as recorded and are not forecast'
    );
    expect(container.textContent).toContain('as recorded on 2026-11-01');
  });

  it('states the balance left at the end when it does not clear', async () => {
    vi.mocked(api.getMortgageProjection).mockResolvedValue(
      projection([90000, 80000])
    );
    const { container } = view([person('alex', 'Alex')]);
    await waitFor(() =>
      expect(container.textContent).toContain('Mortgage still owed: £90000')
    );
    expect(container.textContent).not.toContain('reaching £0');
  });

  it("brings the balance back to today's money by the page's inflation rate", async () => {
    vi.mocked(api.getMortgageProjection).mockResolvedValue(
      projection(Array(31).fill(100000))
    );
    const { container } = view([person('alex', 'Alex', 10)]);
    // The first year is as recorded; thirty years on it is 100000 / 1.1^30.
    const later = Math.round(100000 / 1.1 ** 30);
    await waitFor(() =>
      expect(container.textContent).toContain(
        `Mortgage still owed: £100000 in ${year}, £${later} in ${year + 30}.`
      )
    );
  });

  it('adds nothing when there is no mortgage, or the request fails', async () => {
    vi.mocked(api.getMortgageProjection).mockResolvedValue({
      ...projection([]),
      mortgage_count: 0,
    });
    const none = view([person('alex', 'Alex')]);
    await waitFor(() => expect(api.getMortgageProjection).toHaveBeenCalled());
    expect(none.container.textContent).not.toContain('Mortgage still owed');
    none.unmount();

    vi.mocked(api.getMortgageProjection).mockRejectedValue(new Error('boom'));
    const failed = view([person('alex', 'Alex')]);
    await waitFor(() =>
      expect(api.getMortgageProjection).toHaveBeenCalledTimes(2)
    );
    expect(failed.container.textContent).toContain(
      'Pension pots and savings left'
    );
    expect(failed.container.textContent).not.toContain('Mortgage still owed');
  });
});

describe('budget mortgage lines that outlast the loan (#12018)', () => {
  const line = (label: string, end_year?: number) => ({
    label,
    amount: 500,
    frequency: 'monthly' as const,
    end_year,
  });
  // The recorded loan is repaid by the end of next year.
  const render_ = async (...expense_items: ReturnType<typeof line>[]) => {
    vi.mocked(api.getMortgageProjection).mockResolvedValue(
      projection([1000, 0, 0])
    );
    const screen = view([person('alex', 'Alex')], { expense_items });
    await screen.findByText(/reaching £0/);
    return screen.container.textContent ?? '';
  };

  it('warns about a line that runs past the payoff year', async () => {
    const text = await render_(line('Mortgage', year + 2));
    expect(text).toContain(
      `"Mortgage" runs until ${year + 2}, but the recorded mortgage is repaid in ${year + 1}`
    );
  });

  it('warns about a mortgage line with no end year', async () => {
    const text = await render_(line('Our mortgage'));
    expect(text).toContain('"Our mortgage" has no end year');
  });

  it('says nothing for a line ending in the payoff year, or other lines', async () => {
    const text = await render_(
      line('Mortgage', year + 1),
      line('Mortgage protection insurance'),
      line('Food')
    );
    expect(text).not.toContain('Check its end year');
  });
});

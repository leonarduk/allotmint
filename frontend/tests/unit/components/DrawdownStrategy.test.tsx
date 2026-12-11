import '@/setupTests';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { createInstance } from 'i18next';
import { describe, expect, it, vi } from 'vitest';

import en from '@/locales/en/translation.json';
import DrawdownStrategy from '@/components/DrawdownStrategy';
import CombinedPensionCashflow from '@/components/CombinedPensionCashflow';
import { DEFAULT_DRAWDOWN } from '@/utils/drawdown';
import type { CashflowPerson } from '@/utils/pensionCashflow';

function renderWithI18n(ui: React.ReactElement) {
  const i18n = createInstance();
  i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
}

describe('DrawdownStrategy', () => {
  it('shows the defaults and hides the years until tax-free cash is staged', () => {
    renderWithI18n(
      <DrawdownStrategy saved={undefined} update={vi.fn()} loading={false} />
    );

    expect(screen.getByLabelText(/25% of each withdrawal/)).toBeChecked();
    expect(screen.getByLabelText(/Savings first, then pension/)).toBeChecked();
    expect(screen.queryByLabelText(/Years to take it over/)).toBeNull();
    expect(screen.getByLabelText(/Personal allowance/)).toHaveValue(12570);
    expect(screen.getByLabelText(/^Lump sum allowance/)).toHaveValue(268275);
  });

  it('offers the surplus choice and limit only for the basic-rate order', () => {
    const update = vi.fn();
    renderWithI18n(
      <DrawdownStrategy
        saved={{ order: 'basic_rate_first' }}
        update={update}
        loading={false}
      />
    );

    expect(screen.getByLabelText(/Draw only what spending needs/)).toBeChecked();
    expect(screen.getByLabelText(/Basic-rate limit/)).toHaveValue(50270);
    fireEvent.click(screen.getByLabelText(/Always fill the band/));

    expect(update).toHaveBeenCalledWith({
      order: 'basic_rate_first',
      band_surplus: 'save',
    });
  });

  it('saves a change on top of what was saved', () => {
    const update = vi.fn();
    renderWithI18n(
      <DrawdownStrategy
        saved={{ order: 'allowance_first' }}
        update={update}
        loading={false}
      />
    );

    fireEvent.click(screen.getByLabelText(/equal yearly instalments/));

    expect(update).toHaveBeenCalledWith({
      order: 'allowance_first',
      tax_free_cash: 'staged',
    });
  });

  it('saves a valid number of years only when editing ends', () => {
    const update = vi.fn();
    renderWithI18n(
      <DrawdownStrategy
        saved={{ tax_free_cash: 'staged', tax_free_years: 3 }}
        update={update}
        loading={false}
      />
    );
    const years = screen.getByLabelText(/Years to take it over/);

    fireEvent.change(years, { target: { value: '0' } });
    fireEvent.blur(years);
    fireEvent.change(years, { target: { value: '' } });
    fireEvent.blur(years);
    fireEvent.change(years, { target: { value: '5' } });
    expect(update).not.toHaveBeenCalled();

    fireEvent.blur(years);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      tax_free_cash: 'staged',
      tax_free_years: 5,
    });
  });
});

describe('CombinedPensionCashflow drawdown columns', () => {
  const retiree = {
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
      pension_pot_gbp: 0,
      earliest_retirement_age: null,
      inflation_pct: 0,
      retirement_income_breakdown: { defined_contribution_annual: 20000 },
      forecast: Array.from({ length: 31 }, (_, i) => ({
        age: 60 + i,
        income: 0,
      })),
    },
  } as unknown as CashflowPerson;

  it('lists tax-free and taxable pension withdrawals and the staging note', () => {
    const { container } = renderWithI18n(
      <CombinedPensionCashflow
        people={[retiree]}
        targetAnnual={30000}
        isas={{ total: 100000 } as never}
        drawdown={{
          ...DEFAULT_DRAWDOWN,
          taxFreeCash: 'staged',
          taxFreeYears: 4,
          order: 'allowance_first',
        }}
        formatMoney={(value) => `£${Math.round(value)}`}
      />
    );
    const text = container.textContent ?? '';

    expect(text).toContain('Pension withdrawn tax-free');
    expect(text).toContain('Pension withdrawals and savings used');
    expect(text).toContain('Pension withdrawn taxable');
    expect(text).toContain('4 equal yearly instalments');
    expect(text).toContain('£12570 personal allowance');
    expect(text).not.toContain('Savings pay the spending gap first, including');
  });

  it('adds no notes or columns for a plan with no pension drawn', () => {
    const { container } = renderWithI18n(
      <CombinedPensionCashflow
        people={[
          {
            ...retiree,
            forecast: { ...retiree.forecast, projected_pot_gbp: 0 },
          } as CashflowPerson,
        ]}
        targetAnnual={30000}
        isas={{ total: 100000 } as never}
        formatMoney={(value) => `£${Math.round(value)}`}
      />
    );

    expect(container.textContent).not.toContain('Pension withdrawn tax-free');
    expect(container.textContent).not.toContain(
      'Pension withdrawals and savings used'
    );
    expect(container.textContent).not.toContain('equal yearly instalments');
  });
});

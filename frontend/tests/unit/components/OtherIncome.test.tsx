import '@/setupTests';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { createInstance } from 'i18next';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import OtherIncomeFields from '@/components/OtherIncomeFields';
import CombinedPensionCashflow from '@/components/CombinedPensionCashflow';
import PartTimeWhatIf from '@/components/PartTimeWhatIf';
import en from '@/locales/en/translation.json';
import type { CashflowPerson } from '@/utils/pensionCashflow';

const show = (element: ReactElement) => {
  const i18n = createInstance();
  i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  return render(<I18nextProvider i18n={i18n}>{element}</I18nextProvider>);
};

const type = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

const formatMoney = (value: number) => `£${Math.round(value)}`;

afterEach(cleanup);

describe('OtherIncomeFields', () => {
  const props = {
    owner: 'alex',
    name: 'Alex',
    loading: false,
    formatMoney,
  };

  it('saves a line with the years and contributions entered', () => {
    const update = vi.fn();
    show(<OtherIncomeFields {...props} settings={{}} update={update} />);
    type(/other income description/, 'Consulting');
    type(/other income a year/, '12000');
    type(/until year/, '2040');
    type(/you pay into your pension/, '2000');
    fireEvent.click(screen.getByRole('button', { name: /add other income/ }));

    expect(update).toHaveBeenCalledWith({
      other_income: [
        {
          label: 'Consulting',
          amount: 12_000,
          type: 'earnings',
          end_year: 2040,
          contribution_annual: 2_000,
        },
      ],
    });
  });

  it('offers contributions for earnings only, and drops them otherwise', () => {
    const update = vi.fn();
    show(<OtherIncomeFields {...props} settings={{}} update={update} />);
    type(/you pay into your pension/, '2000');
    type(/kind of other income/, 'taxable');
    expect(screen.queryByLabelText(/you pay into your pension/)).toBeNull();
    type(/other income description/, 'Rent');
    type(/other income a year/, '6000');
    fireEvent.click(screen.getByRole('button', { name: /add other income/ }));

    expect(update).toHaveBeenCalledWith({
      other_income: [{ label: 'Rent', amount: 6_000, type: 'taxable' }],
    });
  });

  it('removes the last line by clearing the field', () => {
    const update = vi.fn();
    show(
      <OtherIncomeFields
        {...props}
        settings={{
          other_income: [{ label: 'Rent', amount: 6_000, type: 'taxable' }],
        }}
        update={update}
      />
    );
    fireEvent.click(
      screen.getByRole('button', { name: /remove other income Rent/ })
    );
    expect(update).toHaveBeenCalledWith({ other_income: undefined });
  });
});

describe('PartTimeWhatIf', () => {
  const person: CashflowPerson = {
    owner: 'alex',
    name: 'Alex',
    forecast: {
      dob: '1966-06-15',
      retirement_age: 60,
      state_pension_age: 67,
      projected_pot_gbp: 0,
      forecast: Array.from({ length: 20 }, (_, i) => ({
        age: 60 + i,
        income: 0,
      })),
    } as unknown as CashflowPerson['forecast'],
    contributionAnnual: 0,
    pensionMethod: 'net_pay',
  };

  it('shows the verdict with the earnings beside the plan as it is', () => {
    show(
      <PartTimeWhatIf
        people={[person]}
        targetAnnual={10_000}
        isas={{ total: 100_000, byOwner: {} } as never}
        formatMoney={formatMoney}
      />
    );
    expect(screen.queryByRole('status')).toBeNull();
    type(/Part-time earnings a year/, '10000');

    const shown = screen.getByRole('status').textContent;
    expect(shown).toContain('As planned:');
    expect(shown).toContain('Alex earning £10000 a year for 3 years:');
  });
});

describe('pot warnings with contributions from earnings', () => {
  it('warns once for a run of years in which a refilled pot empties', () => {
    const person: CashflowPerson = {
      owner: 'alex',
      name: 'Alex',
      forecast: {
        dob: '1966-06-15',
        retirement_age: 60,
        state_pension_age: 67,
        projected_pot_gbp: 1_000,
        forecast: Array.from({ length: 20 }, (_, i) => ({
          age: 60 + i,
          income: 0,
        })),
      } as unknown as CashflowPerson['forecast'],
      contributionAnnual: 0,
      pensionMethod: 'net_pay',
      otherIncome: [
        {
          label: 'Job',
          amount: 5_000,
          type: 'earnings',
          contribution_annual: 1_000,
        },
      ],
    };
    show(
      <CombinedPensionCashflow
        people={[person]}
        targetAnnual={30_000}
        isas={{ total: 0, byOwner: {} } as never}
        formatMoney={formatMoney}
      />
    );
    expect(screen.getAllByText(/pension pot .*run/i)).toHaveLength(1);
  });
});

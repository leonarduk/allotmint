import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import AnnuityFields from '@/components/AnnuityFields';
import AnnuitySummary from '@/components/AnnuitySummary';
import '@/i18n';

const props = {
  owner: 'alex',
  name: 'Alex',
  loading: false,
  formatMoney: (value: number) => `£${value}`,
};

const ANNUITY = {
  price_gbp: 100000,
  annual_income_gbp: 6000,
  start_age: 66,
  increase: 'none' as const,
};

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('AnnuityFields', () => {
  it('saves an annuity once every figure is entered', () => {
    const update = vi.fn();
    render(<AnnuityFields {...props} settings={{}} update={update} />);
    const add = screen.getByRole('button', { name: 'Alex: add annuity' });
    type('Alex: annuity purchase price (£)', '100000');
    type('Alex: annuity amount a year (£)', '6000');
    type('Alex: annuity bought at age', '66');
    type('Alex: annuity yearly increase', 'fixed');
    expect(add).toBeDisabled();
    type('Alex: annuity increase (% a year)', '3');
    fireEvent.click(add);
    expect(update).toHaveBeenCalledWith({
      annuity: { ...ANNUITY, increase: 'fixed', increase_pct: 3 },
    });
  });

  it('saves a joint-life share for a surviving partner (#12097)', () => {
    const update = vi.fn();
    render(<AnnuityFields {...props} settings={{}} update={update} />);
    type('Alex: annuity purchase price (£)', '100000');
    type('Alex: annuity amount a year (£)', '6000');
    type('Alex: annuity bought at age', '66');
    type('Alex: share for a surviving partner (%, optional)', '150');
    const add = screen.getByRole('button', { name: 'Alex: add annuity' });
    expect(add).toBeDisabled();
    type('Alex: share for a surviving partner (%, optional)', '50');
    fireEvent.click(add);
    expect(update).toHaveBeenCalledWith({
      annuity: { ...ANNUITY, joint_life_pct: 50 },
    });
  });

  it('says what share of a saved annuity continues to a partner', () => {
    render(
      <AnnuityFields
        {...props}
        update={vi.fn()}
        settings={{ annuity: { ...ANNUITY, joint_life_pct: 50 } }}
      />
    );
    expect(
      screen.getByText(/Joint life: 50% continues to a surviving partner\./)
    ).toBeInTheDocument();
  });

  it('shows the saved annuity with its implied rate and removes it', () => {
    const update = vi.fn();
    render(
      <AnnuityFields
        {...props}
        update={update}
        settings={{ annuity: ANNUITY }}
      />
    );
    expect(screen.getByText(/Implied rate.*6\.00%/)).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Alex: remove annuity' })
    );
    expect(update).toHaveBeenCalledWith({ annuity: undefined });
  });
});

describe('AnnuitySummary', () => {
  const summary = (price: number | null) =>
    render(
      <AnnuitySummary
        owner="alex"
        annuity={ANNUITY}
        dob="1960-06-15"
        formatMoney={props.formatMoney}
        rows={
          price === null
            ? []
            : [
                {
                  year: 2026,
                  annuityPurchases: [
                    {
                      owner: 'alex',
                      price,
                      annualAmount: price * 0.06,
                      taxFreeCash: price / 3,
                    },
                  ],
                } as never,
              ]
        }
      />
    );

  it('says when the price was reduced to fit the pot', () => {
    summary(75000);
    expect(screen.getByText(/Bought in 2026 \(age 66\)/)).toBeInTheDocument();
    expect(screen.getByText(/could not cover/)).toHaveAttribute(
      'data-level',
      'check'
    );
  });

  it('says when nothing was bought', () => {
    summary(null);
    expect(screen.getByText(/Not bought/)).toHaveAttribute(
      'data-level',
      'check'
    );
  });
});

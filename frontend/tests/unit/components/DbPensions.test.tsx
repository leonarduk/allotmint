import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import DbPensions from '@/components/DbPensions';
import '@/i18n';

const props = {
  owner: 'alex',
  name: 'Alex',
  loading: false,
  formatMoney: (value: number) => `£${value}`,
};

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('DbPensions survivor share (#12097)', () => {
  const fill = () => {
    type('Alex: scheme name', 'Works');
    type('Alex: scheme pension (£/yr)', '10000');
    type('Alex: scheme paid from age', '60');
  };

  it('saves a scheme without a survivor share as before', () => {
    const update = vi.fn();
    render(<DbPensions {...props} settings={{}} update={update} />);
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Alex: add scheme' }));
    expect(update).toHaveBeenCalledWith({
      db_pensions: [
        { name: 'Works', annual_income_gbp: 10000, normal_retirement_age: 60 },
      ],
    });
  });

  it('saves the survivor percentage, within 0 to 100', () => {
    const update = vi.fn();
    render(<DbPensions {...props} settings={{}} update={update} />);
    fill();
    const add = screen.getByRole('button', { name: 'Alex: add scheme' });
    type("Alex: survivor's pension (% of it, optional)", '101');
    expect(add).toBeDisabled();
    type("Alex: survivor's pension (% of it, optional)", '50');
    fireEvent.click(add);
    expect(update).toHaveBeenCalledWith({
      db_pensions: [
        {
          name: 'Works',
          annual_income_gbp: 10000,
          normal_retirement_age: 60,
          survivor_pct: 50,
        },
      ],
    });
  });

  it('lists the survivor share of a saved scheme', () => {
    render(
      <DbPensions
        {...props}
        update={vi.fn()}
        settings={{
          db_pensions: [
            {
              name: 'Works',
              annual_income_gbp: 10000,
              normal_retirement_age: 60,
              survivor_pct: 50,
            },
          ],
        }}
      />
    );
    expect(
      screen.getByText(
        'Works: £10000 a year from age 60, 50% of it to a surviving partner'
      )
    ).toBeInTheDocument();
  });
});

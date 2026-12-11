import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import EstateNote from '@/components/EstateNote';
import type { CashflowPerson, CashflowRow } from '@/utils/pensionCashflow';
import '@/i18n';

const person = (owner: string) =>
  ({ owner, name: owner }) as unknown as CashflowPerson;

const row = (year: number, balance: number | null, pensionPot: number) =>
  ({ year, balance, pensionPot }) as unknown as CashflowRow;

const money = (value: number) =>
  `£${Math.round(value).toLocaleString('en-GB')}`;

const show = (rows: CashflowRow[], people: CashflowPerson[]) =>
  render(<EstateNote rows={rows} people={people} formatMoney={money} />);

describe('EstateNote (#12097)', () => {
  it('gives the estate and estimated tax in the last year of the plan', () => {
    show([row(2030, 1, 0), row(2040, 300_000, 500_000)], [person('Alex')]);

    const note = screen.getByTestId('estate-estimate');
    expect(note).toHaveTextContent('Estate and inheritance tax (estimate)');
    expect(note).toHaveTextContent(
      'At the end of 2040, the last year of the plan, the estimated estate is £800,000 (£500,000 in pension pots and £300,000 in savings)'
    );
    // 800,000 less one 325,000 band, at 40%.
    expect(note).toHaveTextContent('inheritance tax on it is £190,000');
    expect(note).toHaveTextContent('nil-rate bands of £325,000');
    expect(note).toHaveTextContent('40% above a nil-rate band of £325,000');
    expect(note).toHaveTextContent('from 2027');
    expect(note).not.toHaveTextContent('civil partners');
  });

  it('says no tax is estimated within the bands, and how a couple is taken', () => {
    show([row(2040, 200_000, 300_000)], [person('Alex'), person('Sam')]);

    const note = screen.getByTestId('estate-estimate');
    expect(note).toHaveTextContent('within nil-rate bands of £650,000');
    expect(note).toHaveTextContent('no inheritance tax is estimated');
    expect(note).toHaveTextContent('married or civil partners');
  });

  it('states no estate when the balance is unknown at the end', () => {
    show([row(2040, null, 300_000)], [person('Alex')]);

    expect(screen.getByTestId('estate-estimate')).toHaveTextContent(
      'The savings balance is not known by the end of the plan'
    );
  });
});

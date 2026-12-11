import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PensionDbScheme } from '@/api';
import SurvivorWhatIf from '@/components/SurvivorWhatIf';
import type { CashflowPerson } from '@/utils/pensionCashflow';
import '@/i18n';

/** Invented people, each with State Pension-free DB income only. */
function person(
  owner: string,
  birth: number,
  until: number,
  db = 0,
  schemes?: PensionDbScheme[]
): CashflowPerson {
  const currentAge = 2026 - birth;
  return {
    owner,
    name: owner,
    contributionAnnual: 0,
    pensionMethod: 'net_pay',
    dbPensions: schemes,
    forecast: {
      dob: `${birth}-06-15`,
      retirement_age: 60,
      current_age: currentAge,
      forecast: Array.from({ length: until - currentAge }, (_, i) => ({
        age: currentAge + i,
        income: db,
        defined_benefit_income: db,
        state_pension_income: 0,
      })),
      projected_pot_gbp: 0,
      pension_pot_gbp: 0,
      earliest_retirement_age: null,
      retirement_income_breakdown: { defined_contribution_annual: 0 },
    },
  };
}

const works = (survivor_pct?: number): PensionDbScheme => ({
  name: 'Works',
  annual_income_gbp: 10000,
  normal_retirement_age: 60,
  ...(survivor_pct === undefined ? {} : { survivor_pct }),
});

const show = (schemes: PensionDbScheme[], savingsGrowthPct?: number) =>
  render(
    <SurvivorWhatIf
      people={[
        person('Alex', 1960, 90, 10000, schemes),
        person('Sam', 1962, 90),
      ]}
      targetAnnual={9000}
      isas={{ total: 50000 }}
      savingsGrowthPct={savingsGrowthPct}
      formatMoney={(value) => `£${Math.round(value)}`}
    />
  );

describe('SurvivorWhatIf (#12097)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 5, 1));
  });
  afterEach(() => vi.useRealTimers());

  it("shows the survivor's first year alone, with the survivor pension", () => {
    show([works(50)]);
    // Alex is 75 in 2035, when Sam is 73.
    expect(screen.getByLabelText('Alex: dies at age')).toHaveValue(75);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(
      'From 2035, Sam (age 73) is on their own: income after tax of £5000 a year against household spending of £6000, £1000 short.'
    );
    expect(status).toHaveTextContent(
      "That includes £5000 a year before tax in survivor's pensions from Alex's schemes and annuity."
    );
    expect(status).toHaveTextContent("With Alex's plan ending at 75:");
  });

  it("grows savings at the plan's rate, as the verdict does", () => {
    show([works(50)]);
    const flat = screen.getByRole('status').textContent;
    cleanup();
    show([works(50)], 5);
    expect(screen.getByRole('status').textContent).not.toBe(flat);
  });

  it('says when no survivor pension is entered for a scheme', () => {
    show([works()]);
    expect(screen.getByRole('status')).toHaveTextContent(
      "No survivor's pension is entered for Alex's defined benefit schemes or annuity, so they stop."
    );
  });

  it('asks for an age within the plan and follows the person chosen', () => {
    show([works(50)]);
    fireEvent.change(screen.getByLabelText('Alex: dies at age'), {
      target: { value: '95' },
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Enter a whole age from 67 to 89, before Alex's plan-until age of 90."
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Whose plan ends first'), {
      target: { value: '1' },
    });
    expect(screen.getByLabelText('Sam: dies at age')).toHaveValue(75);
    expect(screen.getByRole('status')).toHaveTextContent(
      'From 2037, Alex (age 77) is on their own'
    );
  });
});

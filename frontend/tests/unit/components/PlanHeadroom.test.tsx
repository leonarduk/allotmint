import '@/setupTests';
import { render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { createInstance } from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import en from '@/locales/en/translation.json';
import PlanHeadroom from '@/components/PlanHeadroom';
import type { CashflowPerson } from '@/utils/pensionCashflow';
import {
  earliestLastingAge,
  planLasts,
  spendingHeadroom,
  whatIfCashflow,
  type WhatIfPlan,
} from '@/utils/pensionWhatIf';

// Aged 60, still working, with no pot: the salary builds the savings that pay
// the bills once it stops.
const worker = {
  owner: 'alex',
  name: 'Alex',
  salaryGross: 40000,
  contributionAnnual: 0,
  pensionMethod: 'net_pay',
  forecast: {
    dob: '1966-06-15',
    retirement_age: 66,
    current_age: 60,
    state_pension_age: 67,
    projected_pot_gbp: 0,
    pension_pot_gbp: 0,
    earliest_retirement_age: null,
    investment_growth_pct: 5,
    inflation_pct: 2,
    retirement_income_breakdown: { defined_contribution_annual: 0 },
    forecast: Array.from({ length: 20 }, (_, i) => ({
      age: 60 + i,
      income: 0,
    })),
  },
} as unknown as CashflowPerson;

const retiringAt = (age: number): CashflowPerson => ({
  ...worker,
  forecast: { ...worker.forecast, retirement_age: age },
});

const plan = (savings = 200000, age = 66): WhatIfPlan => ({
  people: [retiringAt(age)],
  targetAnnual: 18000,
  budget: { current_expenses_monthly: 1500 },
  isas: { total: savings },
});

const TODAY = new Date('2026-01-01T12:00:00Z');

const lastsWithChange = (change: number, monthly: number) => {
  const inputs = plan();
  return planLasts(
    inputs.people,
    whatIfCashflow(inputs, TODAY, 1 + change / monthly)
  );
};

const lastsAtAge = async (age: number, savings = 200000) => {
  const inputs = plan(savings, age);
  return planLasts(inputs.people, whatIfCashflow(inputs, TODAY));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(TODAY);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('plan headroom figures (#12120)', () => {
  it('finds the spending at which the plan lasts, and not £1 beyond', () => {
    const found = spendingHeadroom(plan(), TODAY)!;
    expect(found).toMatchObject({ kind: 'edge', monthly: 1500, year: 2032 });
    expect(found.monthlyChange).not.toBe(0);
    expect(lastsWithChange(found.monthlyChange, found.monthly)).toBe(true);
    expect(lastsWithChange(found.monthlyChange + 1, found.monthly)).toBe(false);
  });

  it('agrees with the 10% what-if lines', () => {
    const { monthlyChange, monthly } = spendingHeadroom(plan(), TODAY)!;
    for (const factor of [0.9, 1.1]) {
      const inputs = plan();
      expect(
        planLasts(inputs.people, whatIfCashflow(inputs, TODAY, factor))
      ).toBe(monthlyChange >= (factor - 1) * monthly);
    }
  });

  it('gives a negative change when the plan does not last', () => {
    const found = spendingHeadroom(plan(0, 62), TODAY)!;
    expect(found.kind).toBe('edge');
    expect(found.monthlyChange).toBeLessThan(0);
  });

  it('claims nothing when the balance is unknown', () => {
    const inputs = {
      ...plan(),
      people: [{ ...retiringAt(66), salaryGross: undefined }],
    };
    expect(spendingHeadroom(inputs, TODAY)).toBeNull();
  });

  it('finds the earliest age that lasts, and not the year before', async () => {
    const found = await earliestLastingAge(66, 60, 79, lastsAtAge);
    expect(found.kind).toBe('earliest');
    const { age } = found as { age: number };
    expect(age).toBeLessThan(66);
    expect(await lastsAtAge(age)).toBe(true);
    expect(await lastsAtAge(age - 1)).toBe(false);
  });

  it('steps up to the first age that lasts from a plan that does not', async () => {
    const found = await earliestLastingAge(62, 60, 79, (age) =>
      Promise.resolve(age >= 68)
    );
    expect(found).toEqual({ kind: 'earliest', age: 68 });
  });

  it('says when the youngest age lasts, or no age does', async () => {
    const all = () => Promise.resolve(true);
    const none = vi.fn().mockResolvedValue(false);
    expect(await earliestLastingAge(66, 60, 90, all)).toEqual({
      kind: 'youngest',
      age: 60,
    });
    expect(await earliestLastingAge(66, 60, 90, none)).toEqual({
      kind: 'none',
      age: 75,
    });
    // The plan's age and the oldest only, not every age between.
    expect(none.mock.calls).toEqual([[66], [75]]);
  });
});

type Props = ComponentProps<typeof PlanHeadroom>;

const money = (value: number) => `£${value.toFixed(2)}`;

function renderHeadroom(overrides: Partial<Props> = {}) {
  const i18n = createInstance();
  i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  const forecastAt = vi.fn((age: number) =>
    Promise.resolve(retiringAt(age).forecast)
  );
  render(
    <I18nextProvider i18n={i18n}>
      <PlanHeadroom
        {...plan()}
        currentAge={60}
        deathAge={80}
        forecastAt={forecastAt}
        personFrom={(forecast) => ({ ...worker, forecast })}
        formatMoney={money}
        {...overrides}
      />
    </I18nextProvider>
  );
  return { forecastAt };
}

const ageLine = () => screen.getByTestId('headroom-age').textContent ?? '';

describe('PlanHeadroom (#12120)', () => {
  it('shows both figures without changing the inputs', async () => {
    const inputs = plan();
    const before = structuredClone(inputs);
    const { monthlyChange } = spendingHeadroom(inputs, TODAY)!;
    const { age } = (await earliestLastingAge(66, 60, 79, lastsAtAge)) as {
      age: number;
    };
    renderHeadroom(inputs);
    await waitFor(() => expect(ageLine()).toContain(`${age} is the earliest`));
    expect(ageLine()).toContain(`Retiring at ${age - 1}, they run out.`);
    expect(screen.getByTestId('headroom-spending').textContent).toContain(
      money(Math.abs(monthlyChange))
    );
    expect(inputs).toEqual(before);
  });

  it('keeps the spending figure when an age cannot be forecast', async () => {
    renderHeadroom({ forecastAt: () => Promise.reject(new Error('down')) });
    await waitFor(() =>
      expect(ageLine()).toBe(en.pensionForecast.headroom.ageFailed)
    );
    expect(screen.getByTestId('headroom-spending')).toBeInTheDocument();
  });
});

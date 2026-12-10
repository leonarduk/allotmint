import '@/setupTests';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { createInstance } from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import en from '@/locales/en/translation.json';
import RetirementAgeComparison from '@/components/RetirementAgeComparison';
import type { CashflowPerson } from '@/utils/pensionCashflow';

// Aged 60 and retired, with no pot or salary: only the savings pay the bills.
const saver = {
  owner: 'alex',
  name: 'Alex',
  contributionAnnual: 0,
  pensionMethod: 'net_pay',
  forecast: {
    dob: '1966-06-15',
    retirement_age: 60,
    current_age: 60,
    state_pension_age: 67,
    projected_pot_gbp: 0,
    pension_pot_gbp: 0,
    earliest_retirement_age: null,
    investment_growth_pct: 3,
    inflation_pct: 2,
    retirement_income_breakdown: { defined_contribution_annual: 0 },
    forecast: [60, 61, 62].map((age) => ({ age, income: 0 })),
  },
} as unknown as CashflowPerson;

async function compareWith(savings: number, people = [saver]) {
  const i18n = createInstance();
  i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  render(
    <I18nextProvider i18n={i18n}>
      <RetirementAgeComparison
        people={people}
        targetAnnual={12000}
        budget={{ current_expenses_monthly: 1000 }}
        isas={{ total: savings }}
        currentAge={60}
        deathAge={63}
        forecastAt={() => Promise.reject(new Error('not forecast'))}
        personFrom={() => saver}
        formatMoney={(value) => `£${value.toFixed(2)}`}
      />
    </I18nextProvider>
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Compare retirement ages' })
  );
  const age = people[0].forecast.retirement_age;
  const chosen = await screen.findByText(
    people.length > 1
      ? `Alex retiring at ${age} (your plan):`
      : `Retiring at ${age} (your plan):`
  );
  return chosen.closest('li')?.textContent ?? '';
}

describe('RetirementAgeComparison verdict line (#11947)', () => {
  // A whole first year, so the totals are exact.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('says little or no margin when the lowest balance is a sliver', async () => {
    const line = await compareWith(36500);
    expect(line).toContain('with little or no margin');
    expect(line).not.toContain('the savings last to');
  });

  it('says the savings last when there is a comfortable margin', async () => {
    const line = await compareWith(90000);
    expect(line).toContain('the savings last to the end of the plan');
    expect(line).not.toContain('little or no margin');
  });

  // Regression guard, not a red test: the component already returns `unknown`
  // when `savingsOutlook` is null (it sets `runOutYear` to undefined).
  it('claims no outcome when the balance is unknown (#11901)', async () => {
    // Still working with no salary entered, so no year has a known balance.
    const worker = {
      ...saver,
      forecast: { ...saver.forecast, retirement_age: 62 },
    };
    const line = await compareWith(90000, [worker]);
    expect(line).toContain('the savings balance is not known');
    expect(line).not.toContain('the savings last to');
    expect(line).not.toContain('£0');
  });
});

describe('RetirementAgeComparison with a partner (#11959)', () => {
  const partner = { ...saver, owner: 'sam', name: 'Sam' };

  it('names whose age changes and says the other age is unchanged', async () => {
    await compareWith(90000, [saver, partner]);
    expect(
      screen.getByText(
        'Only Alex’s retirement age changes here. The retirement age for Sam is unchanged.'
      )
    ).toBeInTheDocument();
  });

  it('keeps the single-person wording without a partner', async () => {
    await compareWith(90000);
    expect(screen.queryByText(/is unchanged/)).not.toBeInTheDocument();
  });
});

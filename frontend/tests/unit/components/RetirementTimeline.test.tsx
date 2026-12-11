import '@/setupTests';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createInstance } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PensionForecastResponse } from '@/api';
import RetirementTimeline from '@/components/RetirementTimeline';
import en from '@/locales/en/translation.json';
import type { CashflowPerson } from '@/utils/pensionCashflow';
import { OFFICIAL_GUIDANCE_URLS } from '@/utils/officialGuidance';

const alex: CashflowPerson = {
  owner: 'alex',
  name: 'Alex Example',
  forecast: {
    dob: '1976-03-01',
    retirement_age: 55,
    pension_access_date: '2033-03-01',
    state_pension_date: '2043-03-01',
  } as PensionForecastResponse,
  contributionAnnual: 0,
  pensionMethod: 'net_pay',
  dbPensions: [
    { name: 'Works', annual_income_gbp: 5000, normal_retirement_age: 65 },
  ],
  lumpSums: [{ year: 2030, amount: 10000, label: 'gift' }],
};

const budget = {
  expense_items: [
    {
      label: 'Mortgage',
      amount: 900,
      frequency: 'monthly' as const,
      end_year: 2036,
    },
  ],
};

function show(people: CashflowPerson[], stale = false) {
  const i18n = createInstance();
  i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  return render(
    <I18nextProvider i18n={i18n}>
      <RetirementTimeline
        people={people}
        budget={budget}
        stale={stale}
        formatMoney={(value) => `£${value}`}
      />
    </I18nextProvider>
  );
}

const items = () => screen.getAllByRole('listitem');

describe('RetirementTimeline', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 0, 15));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('states a date, an age and a fact for each entry', () => {
    show([alex]);

    const text = items().map((item) => item.textContent);
    expect(text).toHaveLength(6);
    expect(text[0]).toContain('2030');
    expect(text[0]).toContain('Turns 54 that year');
    expect(text[0]).toContain('£10000 is expected during 2030: gift.');
    // Retiring at 55, so work stops before the pension can be drawn.
    expect(text[1]).toContain('1 March 2031');
    expect(text[1]).toContain('Age 55');
    expect(text[1]).toContain(
      'The pension cannot normally be drawn until 1 March 2033.'
    );
    expect(text[2]).toContain('Pension access age');
    expect(text[3]).toContain(
      'Mortgage (£900 a month) counts up to the end of 2036.'
    );
    expect(text[4]).toContain('The plan counts £5000 a year from Works');
    expect(text[5]).toContain('It is not paid automatically.');
    // One person, so no name is repeated against each entry.
    expect(screen.queryByText(/alex example/i)).not.toBeInTheDocument();
  });

  it('names whose dates they are when planning together', () => {
    const beth = {
      ...alex,
      owner: 'beth',
      name: 'Beth Example',
      dbPensions: [],
      lumpSums: [],
    };
    show([alex, beth]);

    expect(screen.getAllByText(/^Beth Example · Age 55$/)).toHaveLength(1);
    expect(
      screen.getByText(
        'Alex Example · Turns 60 that year, Beth Example · Turns 60 that year'
      )
    ).toBeInTheDocument();
  });

  it('links the legal dates to official guidance and the rest to the plan', async () => {
    const field = document.createElement('input');
    field.id = 'alex-db-schemeName';
    document.body.append(field);
    show([alex]);

    expect(
      screen
        .getAllByRole('link', { name: 'GOV.UK guidance' })
        .map((link) => link.getAttribute('href'))
    ).toEqual([
      OFFICIAL_GUIDANCE_URLS.pensionAccess,
      OFFICIAL_GUIDANCE_URLS.statePensionClaim,
    ]);
    const dbEntry = items()[4];
    await userEvent.click(
      within(dbEntry).getByRole('button', { name: 'Plan setting' })
    );
    expect(field).toHaveFocus();
    field.remove();
  });

  it("takes a partner's entries to the partner's own fields", async () => {
    const beth = {
      ...alex,
      owner: 'beth',
      name: 'Beth Example',
      dbPensions: [
        {
          name: 'Beth scheme',
          annual_income_gbp: 1000,
          normal_retirement_age: 66,
        },
      ],
      lumpSums: [{ year: 2032, amount: 500, label: 'bond' }],
    };
    const targets = [
      [/Beth Example · Age 55Planned retirement/, 'partner-retirement-age'],
      [/Beth scheme/, 'beth-db-schemeName'],
      [/bond/, 'beth-lumpYear'],
    ] as const;
    const fields = targets.map(([, id]) => {
      const field = document.createElement('input');
      field.id = id;
      document.body.append(field);
      return field;
    });
    show([alex, beth]);

    for (const [index, [text]] of targets.entries()) {
      const entry = items().find((item) => text.test(item.textContent ?? ''));
      await userEvent.click(
        within(entry!).getByRole('button', { name: 'Plan setting' })
      );
      expect(fields[index]).toHaveFocus();
    }
    fields.forEach((field) => field.remove());
  });

  it('says so when the dates predate a change to the inputs', () => {
    show([alex], true);
    expect(screen.getByText(/inputs have changed/i)).toBeInTheDocument();
  });

  it('recommends nothing', () => {
    const strings = JSON.stringify(en.pensionForecast.timeline);
    expect(strings).not.toMatch(/should|must|recommend|consider|make sure/i);
  });
});

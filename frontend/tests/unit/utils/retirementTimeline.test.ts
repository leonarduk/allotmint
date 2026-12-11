import { describe, expect, it } from 'vitest';

import type { PensionForecastResponse } from '../../../src/api';
import type { CashflowPerson } from '../../../src/utils/pensionCashflow';
import {
  ageAt,
  retirementTimeline,
  type TimelineEntry,
} from '../../../src/utils/retirementTimeline';
// The birth dates and dates the backend is pinned to by
// tests/backend/common/test_retirement_timeline_dates.py.
import fixture from '../../../../tests/data/retirement_timeline_dates.json';

const TODAY = new Date(2026, 0, 15);

function person(
  forecast: Partial<PensionForecastResponse>,
  extra: Partial<CashflowPerson> = {}
): CashflowPerson {
  return {
    owner: 'alex',
    name: 'Alex Example',
    forecast: {
      dob: '1976-03-01',
      retirement_age: 60,
      ...forecast,
    } as PensionForecastResponse,
    contributionAnnual: 0,
    pensionMethod: 'net_pay',
    ...extra,
  };
}

const ofKind = (entries: TimelineEntry[], kind: TimelineEntry['kind']) =>
  entries.filter((entry) => entry.kind === kind);

describe.each(fixture.cases)(
  '$change ($dob)',
  ({ dob, access, state_pension: statePension }) => {
    const entries = retirementTimeline(
      [
        person({
          dob,
          retirement_age: 67,
          pension_access_age: access.age,
          pension_access_date: access.date,
          state_pension_date: statePension.date,
        }),
      ],
      undefined,
      TODAY
    );

    it('shows the pension access date and age', () => {
      const [entry] = ofKind(entries, 'accessAge');
      expect(entry.date).toBe(access.date);
      expect(entry.ages).toMatchObject([{ years: access.age, months: 0 }]);
    });

    it('shows the State Pension date and age', () => {
      const [entry] = ofKind(entries, 'statePension');
      expect(entry.date).toBe(statePension.date);
      expect(entry.ages).toMatchObject([
        { years: statePension.years, months: statePension.months },
      ]);
    });
  }
);

describe('retirementTimeline', () => {
  const alex = person(
    {
      pension_access_date: '2033-03-01',
      state_pension_date: '2043-03-01',
    },
    {
      dbPensions: [
        { name: 'Works', annual_income_gbp: 5000, normal_retirement_age: 65 },
      ],
      lumpSums: [
        { year: 2030, amount: 10000, label: 'gift' },
        { year: 2025, amount: 5000, label: 'already received' },
      ],
    }
  );
  const budget = {
    expense_items: [
      {
        label: 'Mortgage',
        amount: 900,
        frequency: 'monthly' as const,
        end_year: 2036,
      },
      {
        label: 'Travel',
        amount: 3000,
        frequency: 'yearly' as const,
        start_year: 2036,
        end_year: 2045,
      },
      { label: 'Food', amount: 400, frequency: 'monthly' as const },
    ],
  };

  it('lists every dated event of the plan, earliest first', () => {
    const entries = retirementTimeline([alex], budget, TODAY);
    expect(entries.map((e) => [e.kind, e.date ?? e.year])).toEqual([
      ['lumpSum', 2030],
      ['accessAge', '2033-03-01'],
      // A line starts at the start of its year and ends at the end of it.
      ['lineStart', 2036],
      ['retirement', '2036-03-01'],
      ['lineEnd', 2036],
      ['dbStart', '2041-03-01'],
      ['statePension', '2043-03-01'],
      ['lineEnd', 2045],
    ]);
  });

  it('gives each year-only entry the age reached in that year', () => {
    const [lump] = ofKind(retirementTimeline([alex], budget, TODAY), 'lumpSum');
    expect(lump.ages).toMatchObject([{ years: 54, months: 0 }]);
  });

  it('gives this year the age turned in it, even before the birthday', () => {
    // Born 1 March 1976: 49 on 15 January 2026 and turning 50 that year,
    // which is the age the cashflow table's 2026 row uses.
    const line = { amount: 1, frequency: 'monthly' as const };
    const entries = retirementTimeline(
      [person({}, { lumpSums: [{ year: 2026, amount: 100, label: 'gift' }] })],
      {
        expense_items: [
          { ...line, label: 'New', start_year: 2026 },
          { ...line, label: 'Last', end_year: 2026 },
          { ...line, label: 'Gone', start_year: 2020, end_year: 2025 },
        ],
      },
      TODAY
    ).filter((entry) => !entry.date);

    expect(
      entries.map((e) => [e.kind, e.year, e.ages[0].years, e.passed])
    ).toEqual([
      ['lumpSum', 2026, 50, false],
      ['lineStart', 2026, 50, false],
      ['lineEnd', 2026, 50, false],
    ]);
  });

  it('covers both people, with both ages on a household line', () => {
    const beth = person(
      { dob: '1978-07-20', retirement_age: 62 },
      { owner: 'beth', name: 'Beth Example' }
    );
    const entries = retirementTimeline([alex, beth], budget, TODAY);
    expect(ofKind(entries, 'retirement').map((e) => [e.owner, e.date])).toEqual(
      [
        ['alex', '2036-03-01'],
        ['beth', '2040-07-20'],
      ]
    );
    expect(ofKind(entries, 'lineStart')[0].ages).toMatchObject([
      { owner: 'alex', years: 60 },
      { owner: 'beth', years: 58 },
    ]);
  });

  it('says when work stops before the pension can be drawn', () => {
    const early = person({
      retirement_age: 55,
      pension_access_date: '2033-03-01',
    });
    const [entry] = ofKind(
      retirementTimeline([early], undefined, TODAY),
      'retirement'
    );
    expect(entry).toMatchObject({
      date: '2031-03-01',
      accessDate: '2033-03-01',
    });
  });

  it('marks a date that has passed, and only that', () => {
    const older = person({
      dob: '1965-05-05',
      retirement_age: 67,
      pension_access_date: '2020-05-05',
    });
    const entries = retirementTimeline([older], undefined, TODAY);
    expect(entries.map((e) => [e.kind, e.passed])).toEqual([
      ['accessAge', true],
      ['retirement', false],
    ]);
  });

  it('is empty without a date of birth', () => {
    expect(retirementTimeline([person({ dob: '' })], undefined, TODAY)).toEqual(
      []
    );
  });
});

describe('ageAt', () => {
  it('counts completed months', () => {
    expect(ageAt('1960-04-06', '2026-05-05')).toEqual({ years: 66, months: 0 });
    expect(ageAt('1960-04-06', '2026-05-06')).toEqual({ years: 66, months: 1 });
  });

  it('counts a month that ends before the birth day is reached', () => {
    // Born 31 July: 4 months after the 66th birthday is 30 November.
    expect(ageAt('1960-07-31', '2026-11-30')).toEqual({ years: 66, months: 4 });
  });

  it('treats 1 March as the birthday of someone born on 29 February', () => {
    expect(ageAt('1976-02-29', '2033-03-01')).toEqual({ years: 57, months: 0 });
  });
});

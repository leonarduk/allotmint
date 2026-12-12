import { createInstance } from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  savingsVerdictDetail,
  savingsVerdictText,
} from '@/lib/savingsVerdictText';
import en from '@/locales/en/translation.json';
import type { CashflowPerson } from '@/utils/pensionCashflow';
import { whatIfCashflow, type WhatIfPlan } from '@/utils/pensionWhatIf';
import { whatIfLines } from '@/utils/whatIfLines';

const i18n = createInstance();
await i18n.init({
  lng: 'en',
  resources: { en: { translation: en } },
  interpolation: { escapeValue: false },
});

const money = (value: number) => `£${value.toFixed(2)}`;

/** Retired at 60 in June 2026, with a pot of `pot` and nothing else. */
const retiree = (pot: number, accessAge?: number): CashflowPerson =>
  ({
    owner: 'alex',
    name: 'Alex',
    salaryGross: 20000,
    contributionAnnual: 0,
    pensionMethod: 'net_pay',
    forecast: {
      dob: '1966-06-15',
      retirement_age: 60,
      current_age: 60,
      state_pension_age: 67,
      projected_pot_gbp: pot,
      pension_pot_gbp: pot,
      pension_access_age: accessAge,
      earliest_retirement_age: null,
      investment_growth_pct: 5,
      inflation_pct: 2,
      retirement_income_breakdown: { defined_contribution_annual: 0 },
      forecast: [60, 61, 62, 63, 64, 65].map((age) => ({ age, income: 0 })),
    },
  }) as unknown as CashflowPerson;

const plan = (
  savings: number,
  pot: number,
  accessAge?: number
): WhatIfPlan => ({
  people: [retiree(pot, accessAge)],
  targetAnnual: 12000,
  budget: { current_expenses_monthly: 1000 },
  isas: { total: savings },
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

/** The Forecast verdict and the what-if line for the plan as it stands. */
function bothWordings(input: WhatIfPlan) {
  const rows = whatIfCashflow(input, new Date());
  const verdict = savingsVerdictText(i18n.t, rows, input.people, money)!;
  const [line] = whatIfLines(
    i18n.t,
    input,
    { ages: [], growth: null, longer: [] },
    undefined,
    money
  );
  if ('note' in line) throw new Error('the plan row has no figures');
  return { verdict, line };
}

describe('Forecast verdict and what-if line agree (#12119)', () => {
  it.each([
    ['the money lasts', plan(90000, 0), 'the money lasts to', 'Yes'],
    [
      'there is little margin',
      plan(72500, 0),
      'little or no margin',
      'little or no margin',
    ],
    [
      'savings are used up',
      plan(6000, 500000),
      'Savings are used up at the end of 2026 and pensions pay the rest',
      'savings used up in 2026',
    ],
  ])('says the same when %s', (_, input, phrase, cell) => {
    const { verdict, line } = bothWordings(input);

    expect(verdict.toLowerCase()).toContain(phrase.toLowerCase());
    expect(line.lasts.toLowerCase()).toContain(cell.toLowerCase());
    expect(verdict).toContain(line.left);
  });

  it('says the same when the savings run out', () => {
    const { verdict, line } = bothWordings(plan(100, 0));
    expect(verdict).toContain('the savings run out in 2026');
    expect(line.lasts).toContain('the savings run out in 2026');
  });
});

describe('drawablePot (#12119)', () => {
  it('is nothing before the access age and the whole pot from it', () => {
    const rows = whatIfCashflow(plan(90000, 100000, 63), new Date());
    // The person turns 63 in 2029.
    for (const row of rows) {
      expect(row.pensionPot).toBeGreaterThan(0);
      expect(row.drawablePot).toBe(row.year < 2029 ? 0 : row.pensionPot);
    }
    expect(rows.some((row) => row.year < 2029)).toBe(true);
    expect(rows.some((row) => row.year >= 2029)).toBe(true);
  });
});

describe('verdict headline and working (#12184)', () => {
  const read = (input: WhatIfPlan) => {
    const rows = whatIfCashflow(input, new Date());
    return {
      headline: savingsVerdictText(i18n.t, rows, input.people, money)!,
      detail: savingsVerdictDetail(i18n.t, rows, money).join(' '),
    };
  };

  it('gives a working household one end figure and no lowest point', () => {
    const worker = retiree(100000, 63);
    worker.forecast.retirement_age = 63;
    const { headline, detail } = read({
      ...plan(90000, 100000),
      people: [worker],
    });

    expect(headline.match(/£/g)).toHaveLength(1);
    expect(headline).not.toContain('lowest point');
    expect(headline).not.toContain('pension pots');
    expect(detail).not.toContain('lowest point');
    expect(detail).toContain('in pension pots (before any tax)');
  });

  it('keeps the lowest point of a retired household in the working', () => {
    const { headline, detail } = read(plan(90000, 0));

    expect(headline.match(/£/g)).toHaveLength(1);
    expect(headline).not.toContain('lowest point');
    expect(detail).toContain('The lowest point is the end of the plan');
  });
});

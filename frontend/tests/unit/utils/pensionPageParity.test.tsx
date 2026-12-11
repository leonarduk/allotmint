/**
 * `backend/pension_page` mirrors these calculations for callers without a
 * browser (#11563). Both sides assert the same file, so a rule changed here
 * alone fails this test; change `backend/pension_page` and the file with it.
 */
import '@/setupTests';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from '@testing-library/react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { createInstance } from 'i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import en from '@/locales/en/translation.json';
import PensionForecast from '@/pages/PensionForecast';
import { isAdultIsaAccount } from '@/utils/accountTypes';
import { householdBudget, monthlyExpenses } from '@/utils/expenses';
import { estateEstimate } from '@/utils/inheritanceTax';
import {
  buildCashflow,
  incomeMilestones,
  retirementDate,
} from '@/utils/pensionCashflow';
import { monthlyContributions } from '@/utils/pensionContributions';
import { takeHomePay } from '@/utils/takeHomePay';

const api = vi.hoisted(() => ({
  getOwners: vi.fn(),
  getPensionForecast: vi.fn(),
  getPensionProfile: vi.fn(),
  getPensionSettings: vi.fn(),
  putPensionSettings: vi.fn(),
  getPortfolio: vi.fn(),
  // No saved plan, so no contribution-gap note (#12049).
  getAllowances: vi.fn(async () => ({ planned_pension: null })),
}));

vi.mock('@/api', async () => ({
  ...(await vi.importActual<typeof import('@/api')>('@/api')),
  ...api,
}));

vi.mock('@/RouteContext', () => ({
  useRoute: () => ({ selectedOwner: 'alex', setSelectedOwner: vi.fn() }),
}));

// Vitest runs from `frontend/`.
const parity = JSON.parse(
  readFileSync(
    resolve(process.cwd(), '../tests/data/pension_page_parity.json'),
    'utf-8'
  )
);

const isoDate = (date: Date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');

describe('pension page parity with the backend', () => {
  it('splits contributions the same way', () => {
    for (const item of parity.contributions) {
      const result = monthlyContributions(item.settings);
      expect({
        own: result.own,
        employer: result.employer,
        needs_salary: result.needsSalary,
        capped: result.capped,
      }).toEqual(item.expected);
    }
  });

  it('picks the same household budget', () => {
    for (const item of parity.budgets) {
      const budget =
        item.partner === null
          ? item.own
          : householdBudget(item.own, item.partner);
      expect(monthlyExpenses(budget) ?? null).toEqual(item.expected_monthly);
    }
  });

  it('counts the same accounts as ISA savings', () => {
    for (const item of parity.isa_account_types) {
      expect(isAdultIsaAccount(item.account_type)).toBe(item.expected);
    }
  });

  it('takes home the same pay', () => {
    for (const { input, expected } of parity.take_home) {
      const result = takeHomePay({
        gross: input.gross,
        contribution: input.contribution,
        method: input.method,
        paysNationalInsurance: input.pays_national_insurance,
        year: input.year,
      });
      expect(result.pension).toBeCloseTo(expected.pension, 6);
      expect(result.incomeTax).toBeCloseTo(expected.income_tax, 6);
      expect(result.nationalInsurance).toBeCloseTo(
        expected.national_insurance,
        6
      );
      expect(result.takeHome).toBeCloseTo(expected.take_home, 6);
    }
  });

  it('dates retirement the same way', () => {
    for (const item of parity.retirement_dates) {
      expect(isoDate(retirementDate(item.dob, item.retirement_age))).toBe(
        item.expected
      );
    }
  });

  it('builds the same cashflow', () => {
    for (const item of parity.cashflows) {
      const people = item.people.map((p: any) => ({
        owner: p.owner,
        name: p.owner,
        forecast: p.forecast,
        salaryGross: p.salary_gross ?? undefined,
        contributionAnnual: p.contribution_annual,
        pensionMethod: p.pension_method,
        lumpSums: p.lump_sums,
        otherIncome: p.other_income,
        dbPensions: p.db_pensions,
      }));
      const rows = buildCashflow(
        people,
        item.retirement_spending,
        item.current_year,
        item.current_monthly ?? undefined,
        item.starting_savings,
        {
          ...(item.today
            ? { today: new Date(`${item.today}T00:00:00`) }
            : {}),
          savingsGrowthPct: item.savings_growth_pct,
        }
      );
      expect(
        rows.map((row) => ({
          year: row.year,
          ages: row.people.map((e) => e.age),
          incomes: row.people.map((e) => e.income),
          statuses: row.people.map((e) => e.status),
          total: row.total,
          lump_sum: row.lumpSum,
          spending: row.spending,
          savings_used: row.savingsUsed,
          net: row.net,
          balance: row.balance,
          gap: row.gap,
          ...(row.otherIncome ? { other_income: row.otherIncome } : {}),
          ...(row.potContributions
            ? { pot_contributions: row.potContributions }
            : {}),
        }))
      ).toEqual(item.expected_rows);
      expect(incomeMilestones(rows).map((row) => row.year)).toEqual(
        item.expected_milestone_years
      );
      // A partner's DB survivor's pension, before tax (#12097).
      if (item.expected_survivor_pensions) {
        expect(
          rows.map((row) => row.people.map((e) => e.survivorDb ?? 0))
        ).toEqual(item.expected_survivor_pensions);
      }
      // An estimated estate and inheritance tax at each year end (#12097).
      if (item.expected_estates) {
        expect(
          rows.map((row) => {
            const estate = estateEstimate(row, people.length);
            return estate && { estate: estate.estate, tax: estate.tax };
          })
        ).toEqual(item.expected_estates);
      }
    }
  });
});

describe('pension page forecast query parity with the backend', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it.each(parity.page_queries as any[])('$name', async (item) => {
    api.getOwners.mockResolvedValue([{ owner: 'alex', accounts: [] }]);
    api.getPensionSettings.mockResolvedValue(item.settings);
    api.putPensionSettings.mockResolvedValue({});
    api.getPensionProfile.mockResolvedValue({
      dob: '1980-06-15',
      current_age: 46,
      state_pension_age: item.state_pension_age,
    });
    api.getPortfolio.mockResolvedValue({ accounts: [] });
    api.getPensionForecast.mockRejectedValue(new Error('not needed'));
    const i18n = createInstance();
    i18n.use(initReactI18next).init({
      lng: 'en',
      resources: { en: { translation: en } },
      interpolation: { escapeValue: false },
    });
    render(
      <MemoryRouter>
        <I18nextProvider i18n={i18n}>
          <PensionForecast />
        </I18nextProvider>
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(screen.getByLabelText(/retirement age/i)).toHaveValue(
        item.query.retirement_age
      )
    );
    const button = screen.getByRole('button', { name: /^forecast$/i });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);

    await waitFor(() => expect(api.getPensionForecast).toHaveBeenCalled());
    const query = item.query;
    const sent = api.getPensionForecast.mock.calls[0][0];
    expect(sent).toMatchObject({
      owner: 'alex',
      deathAge: query.death_age,
      retirementAge: query.retirement_age,
      statePensionAnnual: query.state_pension_annual,
      contributionMonthly: query.contribution_monthly,
      investmentGrowthPct: query.investment_growth_pct,
      desiredIncomeAnnual: query.desired_income_annual,
    });
    // The scheme's name travels with it but is not part of the query string.
    expect(
      (sent.dbPensions ?? []).map(({ name: _name, ...scheme }: any) => scheme)
    ).toEqual(query.db_pensions);
  });
});

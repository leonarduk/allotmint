import '@/setupTests';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { createInstance } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import en from '@/locales/en/translation.json';
// Imported here, not inside a test: loading the pages is slow enough on a busy
// machine to use up a test's time limit.
import PensionForecast from '@/pages/PensionForecast';
import PlanSummary from '@/pages/PlanSummary';

const api = vi.hoisted(() => ({
  getOwners: vi.fn(),
  getPensionForecast: vi.fn(),
  getPensionProfile: vi.fn(),
  getPensionSettings: vi.fn(),
  putPensionSettings: vi.fn(),
  getPortfolio: vi.fn(),
  getAllowances: vi.fn(),
  getRetirementReadinessLatest: vi.fn(),
  getRetirementReadinessHistory: vi.fn(),
  getMortgageProjection: vi.fn(),
  getBotRuns: vi.fn(),
  getTransactions: vi.fn(),
  getPensionPlanNote: vi.fn(),
  getLatestTransactionDates: vi.fn(),
}));

vi.mock('@/api', async () => ({
  ...(await vi.importActual<typeof import('@/api')>('@/api')),
  ...api,
}));

// Resolved unless a test holds it, as if a save were still in flight.
const settingsSave = vi.hoisted(() => ({
  pensionSettingsSaved: vi.fn(async (): Promise<unknown> => undefined),
}));

vi.mock('@/hooks/usePensionSettings', async () => ({
  ...(await vi.importActual<typeof import('@/hooks/usePensionSettings')>(
    '@/hooks/usePensionSettings'
  )),
  ...settingsSave,
}));

const route = vi.hoisted(() => ({
  selectedOwner: 'alex',
  setSelectedOwner: () => {},
}));

vi.mock('@/RouteContext', async () => ({
  RouteContext: (
    await vi.importActual<typeof import('@/contexts/route')>('@/contexts/route')
  ).RouteContext,
  useRoute: () => route,
}));

const notFound = () =>
  Promise.reject(Object.assign(new Error('not found'), { status: 404 }));

const OWNERS = [
  { owner: 'alex', full_name: 'Alex Example', accounts: ['sipp', 'isa'] },
  { owner: 'sam', full_name: 'Sam Example', accounts: ['sipp'] },
];

/** Invented figures: a 51-year-old retiring at 57, with a partner. */
const SETTINGS = {
  alex: {
    partner: 'sam',
    retirement_age: 57,
    death_age: 95,
    monthly_spending: 2500,
    current_expenses_monthly: 2200,
    current_salary_annual: 60000,
    career_path: 'balanced',
    lump_sums: [{ year: 2032, amount: 80000, label: 'Inheritance' }],
    db_pensions: [
      {
        name: 'Old scheme',
        annual_income_gbp: 3000,
        normal_retirement_age: 65,
      },
    ],
  },
  sam: { retirement_age: 60, death_age: 92, current_salary_annual: 30000 },
} as const;

type Query = {
  owner: 'alex' | 'sam';
  retirementAge?: number;
  deathAge: number;
  investmentGrowthPct?: number;
};

const DOB = { alex: '1975-06-15', sam: '1977-03-02' };

/** A forecast that follows what it is asked, so a changed input shows. */
function forecast(query: Query) {
  const age = query.owner === 'alex' ? 51 : 49;
  return {
    dob: DOB[query.owner],
    current_age: age,
    retirement_age: query.retirementAge ?? 67,
    state_pension_age: 67,
    projected_pot_gbp: 260000,
    pension_pot_gbp: query.owner === 'alex' ? 200000 : 50000,
    earliest_retirement_age: null,
    investment_growth_pct: query.investmentGrowthPct ?? 5,
    inflation_pct: 2,
    pension_access_date: query.owner === 'alex' ? '2032-06-15' : '2034-03-02',
    state_pension_date: query.owner === 'alex' ? '2042-06-15' : '2044-03-02',
    forecast: Array.from({ length: query.deathAge - age }, (_, i) => ({
      age: age + i,
      income: age + i >= 67 ? 11500 : 0,
    })),
  };
}

function renderWithI18n(ui: ReactElement, url = '/') {
  const i18n = createInstance();
  i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  return render(
    <MemoryRouter initialEntries={[url]}>
      <I18nextProvider i18n={i18n}>{ui}</I18nextProvider>
    </MemoryRouter>
  );
}

const renderSummary = async (url = '/reports/plan-summary') =>
  renderWithI18n(<PlanSummary />, url);

/** The summary once its what-ifs and data checks are in. */
async function completeSummary() {
  const print = await screen.findByRole('button', {
    name: 'Print or save as PDF',
  });
  await waitFor(() => expect(print).toBeEnabled());
  return screen.getByTestId('plan-summary-sheet');
}

const requests = () =>
  api.getPensionForecast.mock.calls.map(([query]) => query as Query);

describe('plan summary (#12100)', () => {
  beforeEach(() => {
    // Account freshness is part of the data gaps; neither has anything here.
    api.getBotRuns.mockResolvedValue([]);
    api.getLatestTransactionDates.mockResolvedValue({});
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 6));
    api.getOwners.mockResolvedValue(OWNERS);
    api.getPensionPlanNote.mockResolvedValue({ note: null });
    api.getPensionSettings.mockImplementation(
      async (owner: 'alex' | 'sam') => SETTINGS[owner]
    );
    api.putPensionSettings.mockResolvedValue({});
    api.getPensionProfile.mockImplementation(async (owner: 'alex' | 'sam') => ({
      dob: DOB[owner],
      current_age: owner === 'alex' ? 51 : 49,
      state_pension_age: 67,
    }));
    api.getPensionForecast.mockImplementation(async (query: Query) =>
      forecast(query)
    );
    api.getPortfolio.mockImplementation(async (owner: string) => ({
      accounts:
        owner === 'alex'
          ? [{ account_type: 'isa', value_estimate_gbp: 90000, holdings: [] }]
          : [],
    }));
    api.getAllowances.mockResolvedValue({ planned_pension: null });
    api.getRetirementReadinessLatest.mockImplementation(notFound);
    api.getRetirementReadinessHistory.mockImplementation(notFound);
    api.getMortgageProjection.mockImplementation(notFound);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('shows the verdict and assumptions Pension Forecast shows', async () => {
    renderWithI18n(<PensionForecast />);
    const verdict = (await screen.findByTestId('plan-status-verdict'))
      .textContent;
    expect(verdict).toMatch(/^On these assumptions the money/);
    const restsOn = screen.getByTestId('plan-status-rests-on').textContent;
    const deathAge = screen.getByLabelText<HTMLInputElement>('Plan until age');
    const planUntil = deathAge.value;
    const forecastRequests = requests();
    fireEvent.click(screen.getByRole('button', { name: 'Compare what-ifs' }));
    const compare = screen.getByRole('region', {
      name: 'What if one thing changed?',
    });
    await waitFor(() =>
      expect(within(compare).getAllByRole('listitem').length).toBeGreaterThan(0)
    );
    const whatIfs = within(compare)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    // The next check and those behind the disclosure (#12182).
    const gaps = Array.from(
      screen.getByTestId('plan-status-gaps').querySelectorAll('[data-gap]'),
      (item) => item.getAttribute('data-gap')
    );
    const keyDates = Array.from(
      document.querySelectorAll('#retirement-timeline li'),
      (item) => ({
        date: item.querySelector('time')?.getAttribute('datetime'),
        title: item.querySelector('h3')?.textContent ?? '',
        fact: item.querySelector('h3 + p')?.textContent ?? '',
      })
    );
    expect(keyDates.length).toBeGreaterThan(0);
    cleanup();
    api.getPensionForecast.mockClear();

    await renderSummary();
    const sheet = await completeSummary();
    const summary = within(sheet);
    expect(summary.getByTestId('plan-status-verdict').textContent).toBe(
      verdict
    );
    expect(summary.getByTestId('plan-status-rests-on').textContent).toBe(
      restsOn
    );
    expect(
      within(summary.getByTestId('plan-summary-what-ifs'))
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual(whatIfs);
    const summaryDates = within(
      summary.getByTestId('plan-summary-timeline')
    ).getAllByRole('listitem');
    expect(summaryDates).toHaveLength(keyDates.length);
    keyDates.forEach(({ date, title, fact }, index) => {
      const item = summaryDates[index];
      expect(item.querySelector('time')).toHaveAttribute('datetime', date);
      expect(item).toHaveTextContent(title);
      expect(item).toHaveTextContent(fact);
    });
    expect(
      Array.from(sheet.querySelectorAll('[data-gap]'), (item) =>
        item.getAttribute('data-gap')
      )
    ).toEqual(gaps);
    // The same forecasts were asked for, so the same figures came back.
    expect(requests().slice(0, 2)).toEqual(forecastRequests);
    expect(summary.getByTestId('plan-summary-assumptions')).toHaveTextContent(
      `Alex Example: plan until age ${planUntil}; State Pension`
    );
  });

  it('lists the date, rules year, assumptions and money held today', async () => {
    await renderSummary();
    const sheet = await completeSummary();
    expect(sheet).toHaveTextContent(
      'Retirement plan summary: Alex Example + Sam Example'
    );
    expect(sheet).toHaveTextContent(
      'Prepared 6 October 2026, using UK pension figures for 2026/27.'
    );
    const assumptions = within(sheet).getByTestId('plan-summary-assumptions');
    expect(assumptions).toHaveTextContent('inflation at 2% a year');
    expect(assumptions).toHaveTextContent('Sam Example: plan until age 92');
    expect(assumptions).toHaveTextContent(
      'expected lump sum of £80,000.00 in 2032 (Inheritance)'
    );
    const today = within(sheet).getByTestId('plan-summary-today');
    expect(today).toHaveTextContent('Alex Example: pension pot £200,000.00');
    expect(today).toHaveTextContent('Sam Example: pension pot £50,000.00');
    expect(today).toHaveTextContent('DB pension Old scheme: £3,000.00 a year');
    expect(today).toHaveTextContent('£90,000.00');
    expect(sheet).toHaveTextContent('Information only, not advice.');
    expect(sheet.textContent).not.toMatch(/\byou should\b|\bwe recommend\b/i);
    // Read only: nothing is written back to the saved plan.
    expect(api.putPensionSettings).not.toHaveBeenCalled();
  });

  it("shows the owner's note on the plan, and nothing without one", async () => {
    api.getPensionPlanNote.mockResolvedValue({
      note: {
        text: 'Leaving it as it is.',
        look_again: '2027-06',
        noted_on: '2026-12-12',
      },
    });
    await renderSummary();
    expect(await screen.findByTestId('plan-summary-note')).toHaveTextContent(
      'Noted 12 December 2026: Leaving it as it is. Look again: June 2027.'
    );
  });

  it('says so when the note cannot load, and can still be printed', async () => {
    api.getPensionPlanNote.mockRejectedValue(new Error('offline'));
    await renderSummary();
    expect(
      await screen.findByText('Your note could not be loaded.')
    ).toBeInTheDocument();
    expect(screen.queryByTestId('plan-summary-note')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Print or save as PDF' })
      ).toBeEnabled()
    );
  });

  it('gives the lowest balance when the savings run out', async () => {
    api.getPensionSettings.mockResolvedValue({
      retirement_age: 57,
      death_age: 95,
      monthly_spending: 8000,
      current_expenses_monthly: 2200,
      current_salary_annual: 60000,
    });
    await renderSummary();
    const sheet = await completeSummary();
    expect(within(sheet).getByTestId('plan-status-verdict')).toHaveTextContent(
      'the savings run out'
    );
    expect(sheet).toHaveTextContent(
      /The lowest savings balance is -£[\d,.]+, at the end of \d{4}\./
    );
  });

  it('asks for the salary instead of showing a summary without it', async () => {
    api.getPensionSettings.mockResolvedValue({ savings_basis: 'percent' });
    await renderSummary();
    expect(
      await screen.findByText(en.planStatus.needsSalary)
    ).toBeInTheDocument();
    expect(screen.queryByTestId('plan-summary-sheet')).not.toBeInTheDocument();
  });

  it('prints a plan with no cashflow, without what-ifs', async () => {
    api.getPensionSettings.mockResolvedValue({
      retirement_age: 57,
      db_pensions: [
        {
          name: 'Old scheme',
          annual_income_gbp: 3000,
          normal_retirement_age: 65,
        },
      ],
    });
    api.getPortfolio.mockResolvedValue({ accounts: [] });
    api.getPensionForecast.mockImplementation(async (query: Query) => ({
      ...forecast(query),
      projected_pot_gbp: 0,
    }));
    await renderSummary();
    const sheet = within(await completeSummary());
    expect(sheet.getByTestId('plan-status-verdict')).toHaveTextContent(
      en.planStatus.noVerdict
    );
    expect(
      sheet.queryByTestId('plan-summary-what-ifs')
    ).not.toBeInTheDocument();
    expect(sheet.getByTestId('plan-summary-today')).toHaveTextContent(
      'Alex Example: DB pension Old scheme: £3,000.00 a year'
    );
  });

  it("checks each partner's own saved inputs for gaps (#12078)", async () => {
    await renderSummary();
    const list = await screen.findByTestId('plan-summary-gaps');
    const gaps = [...list.querySelectorAll('[data-gap]')].map((item) =>
      item.getAttribute('data-gap')
    );
    // Sam saved a retirement age but no State Pension figure; so did Alex.
    expect(gaps).not.toContain('noRetirementAge');
    expect(gaps.filter((kind) => kind === 'noStatePension')).toHaveLength(2);
  });

  it('cannot be printed until the data checks are in', async () => {
    let finish = () => {};
    api.getRetirementReadinessLatest.mockReturnValueOnce(
      new Promise((_, reject) => {
        finish = () => reject(new Error('no readiness run'));
      })
    );
    await renderSummary();
    await screen.findByTestId('plan-summary-sheet');
    const print = screen.getByRole('button', { name: 'Print or save as PDF' });
    expect(print).toBeDisabled();
    finish();
    await waitFor(() => expect(print).toBeEnabled());
  });

  it('waits for a save still in flight before reading the plan', async () => {
    let finishSave = () => {};
    settingsSave.pensionSettingsSaved.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishSave = resolve;
      })
    );
    await renderSummary();
    await waitFor(() =>
      expect(settingsSave.pensionSettingsSaved).toHaveBeenCalled()
    );
    expect(api.getPensionSettings).not.toHaveBeenCalled();
    finishSave();
    await completeSummary();
    expect(api.getPensionSettings).toHaveBeenCalled();
  });

  it('covers only owners the user may see', async () => {
    // The server lists Alex alone: neither the link nor the saved partner may
    // bring Sam's plan in.
    api.getOwners.mockResolvedValue([OWNERS[0]]);
    await renderSummary('/reports/plan-summary?owner=sam');
    const sheet = await completeSummary();
    expect(sheet).toHaveTextContent('Retirement plan summary: Alex Example');
    expect(sheet).not.toHaveTextContent('Sam');
    for (const call of [api.getPensionSettings, api.getPortfolio]) {
      expect(call.mock.calls.map(([owner]) => owner)).not.toContain('sam');
    }
    expect(requests().map((query) => query.owner)).not.toContain('sam');
  });

  it('opens on the owner named in the link', async () => {
    await renderSummary('/reports/plan-summary?owner=sam');
    const sheet = await completeSummary();
    expect(sheet).toHaveTextContent('Retirement plan summary: Sam Example');
    expect(sheet).not.toHaveTextContent('Alex');
  });

  it('says why there is no summary when the forecast cannot run', async () => {
    api.getPensionForecast.mockRejectedValue(
      Object.assign(new Error('missing or invalid dob'), { status: 400 })
    );
    await renderSummary();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "couldn't determine this owner's date of birth"
    );
    expect(screen.queryByTestId('plan-summary-sheet')).not.toBeInTheDocument();
  });

  it('shows no pound amounts in relative view', async () => {
    const { configContext } = await import('@/ConfigContext');
    const { default: PlanSummary } = await import('@/pages/PlanSummary');
    renderWithI18n(
      <configContext.Provider
        value={
          {
            relativeViewEnabled: true,
            tabs: {},
          } as unknown as React.ContextType<typeof configContext>
        }
      >
        <PlanSummary />
      </configContext.Provider>
    );
    expect(screen.getByRole('status')).toHaveTextContent('relative view');
    expect(api.getOwners).not.toHaveBeenCalled();
  });
});

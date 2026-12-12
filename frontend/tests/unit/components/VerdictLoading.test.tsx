import '@/setupTests';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { createInstance } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import en from '@/locales/en/translation.json';
import { resolveDrawdown } from '@/utils/drawdown';
import { writeLastPlan } from '@/utils/lastPlanStore';
import { planInputsHash } from '@/utils/pensionForecastInputs';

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
  getLatestTransactionDates: vi.fn(),
  getBotRuns: vi.fn(),
}));

vi.mock('@/api', async () => ({
  ...(await vi.importActual<typeof import('@/api')>('@/api')),
  ...api,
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

const SETTINGS = {
  partner: 'sam',
  retirement_age: 57,
  death_age: 95,
  monthly_spending: 2500,
  current_expenses_monthly: 2200,
  current_salary_annual: 60000,
};

const FORECAST = {
  dob: '1975-06-15',
  current_age: 51,
  retirement_age: 57,
  state_pension_age: 67,
  projected_pot_gbp: 260000,
  pension_pot_gbp: 200000,
  earliest_retirement_age: null,
  forecast: Array.from({ length: 44 }, (_, i) => ({ age: 51 + i, income: 0 })),
};

const PORTFOLIO = {
  accounts: [{ account_type: 'isa', value_estimate_gbp: 90000, holdings: [] }],
};

const notFound = () =>
  Promise.reject(Object.assign(new Error('not found'), { status: 404 }));

const never = () => new Promise<never>(() => {});

function renderWithI18n(ui: ReactElement) {
  const i18n = createInstance();
  i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  return render(
    <MemoryRouter>
      <I18nextProvider i18n={i18n}>{ui}</I18nextProvider>
    </MemoryRouter>
  );
}

const PAGES = [
  ['Pension Forecast', () => import('@/pages/PensionForecast')],
  ['the Dashboard card', () => import('@/components/DashboardPlanStatus')],
] as const;

describe.each(PAGES)('the verdict on %s (#12122)', (_name, load) => {
  const open = async () => {
    const { default: View } = await load();
    return renderWithI18n(<View />);
  };

  /** A first visit: runs the forecasts, which stores the result. */
  const visit = async () => {
    await open();
    const text = (await screen.findByTestId('plan-status-verdict')).textContent;
    cleanup();
    return text;
  };

  beforeEach(() => {
    api.getOwners.mockResolvedValue([
      { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
      { owner: 'sam', full_name: 'Sam Example', accounts: ['isa'] },
    ]);
    api.getPensionSettings.mockImplementation(async (owner: string) =>
      owner === 'alex' ? SETTINGS : { partner: 'alex' }
    );
    api.putPensionSettings.mockResolvedValue({});
    api.getPensionProfile.mockResolvedValue({
      dob: '1975-06-15',
      current_age: 51,
      state_pension_age: 67,
    });
    api.getPensionForecast.mockResolvedValue(FORECAST);
    api.getPortfolio.mockResolvedValue(PORTFOLIO);
    api.getAllowances.mockResolvedValue({});
    api.getRetirementReadinessLatest.mockImplementation(notFound);
    api.getRetirementReadinessHistory.mockImplementation(notFound);
    api.getMortgageProjection.mockImplementation(notFound);
    api.getLatestTransactionDates.mockResolvedValue({});
    api.getBotRuns.mockResolvedValue([]);
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('asks for each portfolio once per view', async () => {
    await open();
    await screen.findByTestId('plan-status-verdict');
    // The data checks are the last to read the portfolios.
    await waitFor(() =>
      expect(api.getAllowances.mock.calls.length).toBeGreaterThanOrEqual(2)
    );
    expect(api.getPortfolio.mock.calls.map(([owner]) => owner).sort()).toEqual([
      'alex',
      'sam',
    ]);
  });

  it('says what it is waiting for when nothing is stored', async () => {
    api.getPensionForecast.mockImplementation(never);
    await open();
    await waitFor(() =>
      expect(screen.getByTestId('plan-status-loading')).toHaveTextContent(
        'Waiting for the forecast for Alex Example + Sam Example'
      )
    );
  });

  it('shows the last verdict with its time while the forecast runs again', async () => {
    const before = await visit();
    api.getPensionForecast.mockImplementation(never);
    await open();

    const asOf = await screen.findByTestId('plan-status-as-of');
    expect(asOf).toHaveTextContent(/^As of .+\. Updating now…$/);
    expect(screen.getByTestId('plan-status-verdict').textContent).toBe(before);
  });

  it('replaces the last verdict when the fresh one arrives', async () => {
    await visit();
    await open();
    await waitFor(() => expect(api.getPensionForecast).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByTestId('plan-status-as-of')).toBeNull()
    );
    expect(await screen.findByTestId('plan-status-verdict')).toBeVisible();
  });

  it('does not show the last verdict after the saved inputs change', async () => {
    await visit();
    api.getPensionSettings.mockImplementation(async (owner: string) =>
      owner === 'alex'
        ? { ...SETTINGS, monthly_spending: 3000 }
        : { partner: 'alex' }
    );
    api.getPensionForecast.mockImplementation(never);
    await open();

    await waitFor(() =>
      expect(screen.getByTestId('plan-status-loading')).toHaveTextContent(
        'Waiting for the forecast'
      )
    );
    expect(screen.queryByTestId('plan-status-as-of')).toBeNull();
    expect(screen.queryByTestId('plan-status-verdict')).toBeNull();
  });

  it('keeps the last verdict, with the reason, when the update fails', async () => {
    await visit();
    api.getPensionForecast.mockRejectedValue(new Error('timed out'));
    await open();

    await waitFor(() =>
      expect(screen.getByTestId('plan-status-as-of')).toHaveTextContent(
        /^As of .+\. The update failed: .*timed out/
      )
    );
  });
});

describe('the stored verdict (#12122)', () => {
  afterEach(cleanup);

  it('is not shown while a contribution still needs a salary', async () => {
    window.localStorage.clear();
    const settings = {
      savings_basis: 'percent' as const,
      savings_percent: 10,
    };
    api.getOwners.mockResolvedValue([
      { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
    ]);
    api.getPensionSettings.mockResolvedValue(settings);
    api.getPensionProfile.mockResolvedValue({ state_pension_age: 67 });
    api.getPortfolio.mockResolvedValue(PORTFOLIO);
    writeLastPlan('alex', planInputsHash(settings), {
      settings,
      people: [],
      plan: {
        people: [],
        targetAnnual: 30000,
        isas: { total: 1000 },
        drawdown: resolveDrawdown(undefined),
      },
      computedAt: Date.now(),
    });
    const { default: Page } = await import('@/pages/PensionForecast');
    renderWithI18n(<Page />);
    await waitFor(() =>
      expect(screen.getByTestId('plan-status')).toHaveTextContent(/salary/i)
    );
    expect(screen.queryByTestId('plan-status-as-of')).toBeNull();
  });

  it('made on the Dashboard is shown by Pension Forecast', async () => {
    window.localStorage.clear();
    api.getOwners.mockResolvedValue([
      { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
    ]);
    api.getPensionSettings.mockResolvedValue({ ...SETTINGS, partner: '' });
    api.getPensionProfile.mockResolvedValue({ state_pension_age: 67 });
    api.getPensionForecast.mockResolvedValue(FORECAST);
    api.getPortfolio.mockResolvedValue(PORTFOLIO);
    const { default: Card } = await import('@/components/DashboardPlanStatus');
    renderWithI18n(<Card />);
    await screen.findByTestId('plan-status-verdict');
    cleanup();

    api.getPensionForecast.mockImplementation(never);
    const { default: Page } = await import('@/pages/PensionForecast');
    renderWithI18n(<Page />);
    expect(await screen.findByTestId('plan-status-as-of')).toBeVisible();
  });
});

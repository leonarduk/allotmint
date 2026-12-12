import '@/setupTests';
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { createInstance } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  publishPlanSinceVisit,
  usePlanSinceVisitFeed,
} from '@/lib/planVerdictFeed';
import { resetBalanceChecks } from '@/hooks/useBalanceChecks';
import en from '@/locales/en/translation.json';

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
  getPlanVerdictBaseline: vi.fn(),
  recordPlanVerdict: vi.fn(),
  getPensionPlanHistory: vi.fn(),
  getLatestTransactionDates: vi.fn(),
  recordBalanceCheck: vi.fn(),
  getBotRuns: vi.fn(),
  getPensionPlanNote: vi.fn(),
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

const notFound = () =>
  Promise.reject(Object.assign(new Error('not found'), { status: 404 }));

/** A 51-year-old planning to retire at 57, with one expected lump sum. */
const SETTINGS = {
  retirement_age: 57,
  death_age: 95,
  monthly_spending: 2500,
  current_expenses_monthly: 2200,
  current_salary_annual: 60000,
  lump_sums: [{ year: 2032, amount: 80000, label: 'Inheritance' }],
};

const FORECAST = {
  dob: '1975-06-15',
  current_age: 51,
  retirement_age: 57,
  state_pension_age: 67,
  projected_pot_gbp: 260000,
  pension_pot_gbp: 200000,
  earliest_retirement_age: null,
  investment_growth_pct: 5,
  inflation_pct: 2,
  state_pension_annual: 11500,
  retirement_income_breakdown: { defined_contribution_annual: 9000 },
  forecast: Array.from({ length: 95 - 51 }, (_, i) => ({
    age: 51 + i,
    income: 51 + i >= 67 ? 11500 : 0,
  })),
};

function renderWithI18n(ui: ReactElement, path = '/') {
  const i18n = createInstance();
  i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  return render(
    <MemoryRouter initialEntries={[path]}>
      <I18nextProvider i18n={i18n}>{ui}</I18nextProvider>
    </MemoryRouter>
  );
}

describe('plan status (#12071)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 6));
    resetBalanceChecks();
    api.getOwners.mockResolvedValue([
      { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
    ]);
    api.getPensionSettings.mockResolvedValue(SETTINGS);
    api.putPensionSettings.mockResolvedValue({});
    api.getPensionProfile.mockResolvedValue({
      dob: '1975-06-15',
      current_age: 51,
      state_pension_age: 67,
    });
    api.getPensionForecast.mockResolvedValue(FORECAST);
    api.getPortfolio.mockResolvedValue({
      accounts: [
        {
          account_type: 'isa',
          value_estimate_gbp: 90000,
          holdings: [
            {
              ticker: 'FUND.L',
              instrument_type: 'fund',
              market_value_gbp: 90000,
              ongoing_charge_pct: null,
            },
          ],
        },
      ],
    });
    api.getAllowances.mockResolvedValue({
      planned_pension: {
        source: 'forecast',
        planned_to_date_gbp: 3000,
        planned_tax_year_gbp: 6000,
        recorded_gbp: 1200,
        carry_forward: 'not_checked',
      },
    });
    api.getRetirementReadinessLatest.mockImplementation(notFound);
    api.getRetirementReadinessHistory.mockImplementation(notFound);
    api.getMortgageProjection.mockImplementation(notFound);
    api.getPlanVerdictBaseline.mockResolvedValue({ baseline: null, flows: {} });
    api.recordPlanVerdict.mockResolvedValue({
      stored: true,
      recorded_at: 'now',
    });
    api.getLatestTransactionDates.mockResolvedValue({});
    api.getBotRuns.mockResolvedValue([]);
    api.getPensionPlanHistory.mockResolvedValue({ locked: false, entries: [] });
    api.getPensionPlanNote.mockResolvedValue({ note: null });
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    publishPlanSinceVisit(null);
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it.each([
    ['held flat', undefined, 'held flat'],
    ['grown at 5%', 5, 'grow at 5% a year'],
  ])(
    'shows the same verdict as Pension Forecast, savings %s',
    async (_name, rate, rule) => {
      api.getPensionSettings.mockResolvedValue({
        ...SETTINGS,
        savings_growth_pct: rate,
      });
      const { default: PensionForecast } =
        await import('@/pages/PensionForecast');
      renderWithI18n(<PensionForecast />);
      const verdict = await screen.findByTestId('savings-verdict');
      const forecastText = within(verdict).getByRole('status').textContent;
      expect(forecastText).toMatch(/^On these assumptions the savings/);
      // The page's own status card, above the settings form, agrees with it.
      expect(screen.getByTestId('plan-status-verdict').textContent).toBe(
        forecastText
      );
      const forecastCalls = api.getPensionForecast.mock.calls.map(([q]) => q);
      cleanup();
      api.getPensionForecast.mockClear();

      const { default: DashboardPlanStatus } =
        await import('@/components/DashboardPlanStatus');
      renderWithI18n(<DashboardPlanStatus />);
      const card = await screen.findByTestId('plan-status-verdict');
      expect(card.textContent).toBe(forecastText);
      expect(screen.getByTestId('plan-status-rests-on')).toHaveTextContent(
        rule
      );
      // Only the flat line says "today's money", so only it is explained.
      expect(
        screen.queryAllByRole('button', { name: /today's money/i })
      ).toHaveLength(rate === undefined ? 1 : 0);
      // Built from the same request the page sends.
      expect(api.getPensionForecast.mock.calls.map(([q]) => q)).toEqual(
        forecastCalls
      );
    }
  );

  it('lists what the plan rests on and the data it is missing', async () => {
    const { default: DashboardPlanStatus } =
      await import('@/components/DashboardPlanStatus');
    renderWithI18n(<DashboardPlanStatus />);
    await screen.findByTestId('plan-status-verdict');
    expect(screen.getByTestId('plan-status-lump-sums')).toBeInTheDocument();
    const restsOn = screen.getByTestId('plan-status-rests-on');
    expect(restsOn).toHaveTextContent('retirement at age 57');
    expect(restsOn).toHaveTextContent('Balanced (5% a year)');
    expect(restsOn).toHaveTextContent('£2,500.00 a month');
    const gaps = screen.getByTestId('plan-status-gaps');
    await waitFor(() =>
      expect(gaps.querySelector('[data-gap="readinessMissing"]')).not.toBeNull()
    );
    expect(
      gaps.querySelector('[data-gap="contributionsBelow"]')
    ).toHaveTextContent('(£1,200.00) are below the plan to date (£3,000.00)');
    expect(gaps.querySelector('[data-gap="unknownCharges"]')).toHaveTextContent(
      "1 of 1 holdings in the planners' accounts has no fund charge recorded"
    );
    // A setup input not recorded links to the setup step that asks for it.
    expect(gaps.querySelector('[data-gap="noStatePension"] a')).toHaveAttribute(
      'href',
      '/pension/setup?owner=alex&step=pensions'
    );
    // Every link says whose plan it is (#12187).
    const card = within(screen.getByTestId('plan-status'));
    const href = (name: string) =>
      card.getByRole('link', { name }).getAttribute('href');
    expect(href('Check allowances')).toBe('/tax-tools?owner=alex');
    // The footer does not repeat the gap list's readiness link.
    expect(card.getAllByRole('link', { name: 'Run readiness' })).toHaveLength(
      1
    );
    expect(
      await card.findByRole('button', { name: 'Add a note' })
    ).toBeInTheDocument();
    expect(href('Open forecast')).toBe('/pension/forecast?owner=alex');
    expect(href('See key dates')).toBe(
      '/pension/forecast?owner=alex#retirement-timeline'
    );
    for (const link of card.getAllByRole('link', {
      name: 'Run readiness',
    })) {
      expect(link).toHaveAttribute('href', '/pension/forecast?owner=alex');
    }
    const gap = within(
      gaps.querySelector('[data-gap="contributionsBelow"]') as HTMLElement
    );
    expect(
      gap.getAllByRole('link').map((link) => link.getAttribute('href'))
    ).toEqual([
      // No pension account is recorded, so no account is preset for them.
      '/accounts?owner=alex',
      '/pension/forecast?owner=alex#planned-contribution',
    ]);
    // Information only: nothing tells the reader what to do.
    expect(screen.getByTestId('plan-status').textContent).not.toMatch(
      /\byou should\b|\bwe recommend\b/i
    );
  });

  it('states the money left with and without the lump sums (#12185)', async () => {
    api.getPortfolio.mockResolvedValue({
      accounts: [{ account_type: 'isa', value_estimate_gbp: 900000 }],
    });
    const { default: DashboardPlanStatus } =
      await import('@/components/DashboardPlanStatus');
    renderWithI18n(<DashboardPlanStatus />);
    const line = await screen.findByTestId('plan-status-lump-sums');
    const [, amount, instead] =
      line.textContent?.match(
        /^Without the expected lump sums the money lasts, with about £([\d,]+) left at the end instead of £([\d,]+)\.$/
      ) ?? [];
    const value = (text: string) => Number(text.replaceAll(',', ''));
    expect(value(amount)).toBeLessThan(value(instead));
    expect(screen.getByTestId('plan-status').textContent).not.toContain(
      'no worse'
    );
  });

  it.each([
    ['none', 0],
    ['one', 1],
    ['several', 3],
  ])('shows one next check with %s gaps (#12182)', async (_name, count) => {
    const { PlanStatusView } = await import('@/components/PlanStatusCard');
    const gaps = [
      { kind: 'readinessMissing' as const },
      { kind: 'datesUnchecked' as const },
      { kind: 'unknownCharges' as const, unknown: 1, total: 2 },
    ].slice(0, count);
    renderWithI18n(
      <PlanStatusView
        state={{ kind: 'ready', settings: {}, plan: null, people: [] }}
        gaps={gaps}
        where="dashboard"
      />
    );
    const list = screen.getByTestId('plan-status-gaps');

    expect(within(list).queryByText(en.planStatus.noGaps) !== null).toBe(
      count === 0
    );
    expect(within(list).queryByText(en.planStatus.nextCheck) !== null).toBe(
      count > 0
    );
    expect(
      within(list)
        .queryByTestId('plan-status-next-check')
        ?.getAttribute('data-gap') ?? null
    ).toBe(gaps[0]?.kind ?? null);
    const more = within(list).queryByTestId('plan-status-more-checks');
    expect(more !== null).toBe(count > 1);
    if (more) {
      expect(more).not.toHaveAttribute('open');
      expect(more).toHaveTextContent('2 more checks');
      expect(
        [...more.querySelectorAll('[data-gap]')].map((li) =>
          li.getAttribute('data-gap')
        )
      ).toEqual(['datesUnchecked', 'unknownCharges']);
    }
  });

  it('records the verdict and hands its change to the digest (#12079)', async () => {
    const baseline = {
      recorded_at: '2026-09-01T09:00:00+00:00',
      as_of: '2026-09-01',
      verdict: {
        run_out_year: null,
        end_year: 2070,
        lowest_money_gbp: 1_000,
        lowest_year: 2060,
        starting_savings_gbp: 80_000,
        pension_pots_gbp: 190_000,
      },
      // Inputs it cannot re-run: the change is shown without a split.
      inputs: { version: 0, people: [{ owner: 'alex' }] },
      change: null,
      // A gap listed last time that this visit's checks no longer find.
      checks: ['noDob:alex'],
    };
    api.getPlanVerdictBaseline.mockResolvedValue({ baseline, flows: {} });
    function Digest() {
      const visit = usePlanSinceVisitFeed();
      return (
        <p data-testid="feed">
          {visit?.change?.since ?? 'none'} cleared:{String(visit?.cleared)}{' '}
          changed:{String(visit?.settingsChanged)}
        </p>
      );
    }
    const { default: DashboardPlanStatus } =
      await import('@/components/DashboardPlanStatus');
    renderWithI18n(
      <>
        <DashboardPlanStatus />
        <Digest />
      </>
    );

    await waitFor(() =>
      expect(screen.getByTestId('feed')).toHaveTextContent(baseline.recorded_at)
    );
    // Once every data check has answered (#12188).
    await waitFor(() =>
      expect(screen.getByTestId('feed')).toHaveTextContent(
        'cleared:1 changed:false'
      )
    );
    await waitFor(() =>
      expect(api.recordPlanVerdict).toHaveBeenLastCalledWith(
        'alex',
        expect.objectContaining({
          checks: expect.arrayContaining(['readiness']),
        })
      )
    );
    expect(api.getPlanVerdictBaseline).toHaveBeenCalledWith('alex');
    expect(api.recordPlanVerdict).toHaveBeenCalledWith(
      'alex',
      expect.objectContaining({
        verdict: expect.objectContaining({
          lowest_money_gbp: expect.any(Number),
        }),
        inputs: expect.objectContaining({ version: 1 }),
        change: expect.objectContaining({
          previous_recorded_at: baseline.recorded_at,
          parts_gbp: null,
        }),
      })
    );
  });

  it('presets the pension account a contribution is recorded in (#12187)', async () => {
    api.getPortfolio.mockResolvedValue({
      accounts: [
        { account_type: 'isa', holdings: [] },
        { account_type: 'sipp', holdings: [] },
      ],
    });
    await renderDashboardCard();

    expect(
      screen.getByRole('link', {
        name: 'Record what was paid in',
        hidden: true,
      })
    ).toHaveAttribute(
      'href',
      '/accounts?owner=alex&account=sipp&add=transaction'
    );
  });

  const accountGap = () =>
    screen
      .getByTestId('plan-status')
      .querySelector('[data-gap="staleAccount"]');

  const renderDashboardCard = async () => {
    const { default: DashboardPlanStatus } =
      await import('@/components/DashboardPlanStatus');
    renderWithI18n(<DashboardPlanStatus />);
    // Every check has landed once the readiness one is listed.
    await waitFor(() =>
      expect(
        screen
          .getByTestId('plan-status')
          .querySelector('[data-gap="readinessMissing"]')
      ).not.toBeNull()
    );
  };

  const neverChecked = () =>
    screen
      .getByTestId('plan-status')
      .querySelector('[data-gap="neverChecked"]');

  it('puts every never-checked account on one line (#12183)', async () => {
    api.getPortfolio.mockResolvedValue({ accounts: planAccounts });

    await renderDashboardCard();

    expect(accountGap()).toBeNull();
    expect(document.querySelectorAll('[data-gap="neverChecked"]')).toHaveLength(
      1
    );
    expect(neverChecked()).toHaveTextContent(
      '2 accounts have never been checked against a statement.'
    );
    expect(
      within(neverChecked() as HTMLElement).getByRole('link', {
        name: 'See Data as of',
      })
    ).toHaveAttribute('href', '/#data-freshness');
  });

  it('lists a checked account that has gone out of date (#12075)', async () => {
    api.getPortfolio.mockResolvedValue({ accounts: checkedLongAgo });

    await renderDashboardCard();

    expect(neverChecked()).toBeNull();
    const gap = document.querySelector('[data-gap="staleAccount"]');
    expect(gap).toHaveTextContent(
      'Alex Example · ISA: Out of date. ' +
        'Holdings updated —, latest transaction —, last checked 2026-01-05.'
    );
    const links = within(gap as HTMLElement);
    expect(
      links.getByRole('link', {
        name: 'Reconcile a statement for Alex Example · ISA',
      })
    ).toHaveAttribute('href', '/?owner=alex&reconcile=isa');
    expect(
      links.getByRole('link', { name: 'Update Alex Example · ISA' })
    ).toHaveAttribute('href', expect.stringContaining('/accounts'));
  });

  it('leaves out an account that is recent and reconciled', async () => {
    api.getLatestTransactionDates.mockResolvedValue({ isa: '2026-10-01' });
    api.getBotRuns.mockResolvedValue([
      {
        owner: 'alex',
        status: 'ok',
        started_at: '2026-10-02T12:00:00Z',
        report: { account: 'isa', differences: 0 },
      },
    ]);

    await renderDashboardCard();

    expect(accountGap()).toBeNull();
  });

  const holding = [{ ticker: 'FUND.L', name: 'Fund', units: 1 }];
  const planAccounts = ['isa', 'sipp'].map((account_type) => ({
    owner: 'alex',
    account_type,
    currency: 'GBP',
    value_estimate_gbp: 1,
    holdings: holding,
  }));
  const checkedLongAgo = planAccounts
    .slice(0, 1)
    .map((account) => ({ ...account, balance_checked: '2026-01-05' }));
  const cardAccounts = () =>
    [...document.querySelectorAll('[data-gap="staleAccount"]')].map(
      (li) => li.textContent?.split(':')[0]
    );

  it('links to the Dashboard table from another page (#12183)', async () => {
    const { GapItem } = await import('@/components/PlanStatusCard');

    renderWithI18n(
      <GapItem
        gap={{ kind: 'neverChecked', count: 1, stale: false }}
        where="forecast"
      />,
      '/pension/forecast'
    );

    expect(
      screen.getByRole('link', { name: 'See Data as of' })
    ).toHaveAttribute('href', '/#data-freshness');
  });

  it('drops an account once its balance is confirmed (#12183)', async () => {
    const { default: DataFreshness } =
      await import('@/components/DataFreshness');
    await renderDashboardCard();
    expect(neverChecked()).not.toBeNull();
    renderWithI18n(
      <DataFreshness
        accounts={[{ ...planAccounts[0] }]}
        ownerName={() => 'Alex Example'}
      />
    );

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Balance checked today for Alex Example · ISA',
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it matches' }));

    await waitFor(() => expect(neverChecked()).toBeNull());
    expect(api.recordBalanceCheck).toHaveBeenCalledWith(
      'alex',
      'isa',
      '2026-10-06'
    );
  });

  it('flags the same accounts as the Dashboard list (#12075)', async () => {
    api.getPortfolio.mockResolvedValue({ accounts: planAccounts });
    // The SIPP is recent and reconciled; nothing confirms the ISA.
    api.getLatestTransactionDates.mockResolvedValue({ sipp: '2026-10-01' });
    api.getBotRuns.mockResolvedValue([
      {
        owner: 'alex',
        status: 'ok',
        started_at: '2026-10-02T12:00:00Z',
        report: { account: 'sipp', differences: 0 },
      },
    ]);
    const { default: DataFreshness } =
      await import('@/components/DataFreshness');
    await renderDashboardCard();
    renderWithI18n(
      <DataFreshness accounts={planAccounts} ownerName={() => 'Alex Example'} />
    );
    await screen.findByTestId('freshness-alex:isa');

    const listed = screen
      .getAllByTestId(/^freshness-alex:/)
      .filter((row) =>
        /Out of date|No reconciliation/.test(row.textContent ?? '')
      )
      .map((row) => row.querySelector('a')?.textContent);

    expect(listed).toEqual(['Alex Example · ISA']);
    expect(cardAccounts()).toEqual([]);
    expect(neverChecked()).toHaveTextContent('1 account has never been');
  });

  it('checks the dates again when the Dashboard refetches the portfolio', async () => {
    const { default: DashboardPlanStatus } =
      await import('@/components/DashboardPlanStatus');
    const i18n = createInstance();
    i18n.use(initReactI18next).init({
      lng: 'en',
      resources: { en: { translation: en } },
      interpolation: { escapeValue: false },
    });
    const tree = (accounts: typeof planAccounts) => (
      <MemoryRouter>
        <I18nextProvider i18n={i18n}>
          <DashboardPlanStatus portfolioAccounts={accounts} />
        </I18nextProvider>
      </MemoryRouter>
    );
    api.getPortfolio.mockResolvedValue({ accounts: checkedLongAgo });
    const { rerender } = render(tree(planAccounts));
    await waitFor(() => expect(accountGap()).not.toBeNull());

    // An import adds a recent transaction, and the portfolio is fetched again.
    api.getLatestTransactionDates.mockResolvedValue({ isa: '2026-10-05' });
    rerender(tree([...planAccounts]));

    await waitFor(() => expect(accountGap()).toBeNull());
  });

  it('still judges the loaded ledger when the other one fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.getLatestTransactionDates.mockImplementation((owner: string) =>
      owner === 'sam'
        ? Promise.reject(new Error('offline'))
        : Promise.resolve({})
    );
    api.getPortfolio.mockResolvedValue({ accounts: checkedLongAgo });
    const { usePlanGaps } = await import('@/hooks/usePlanGaps');
    const base = {
      owner: 'alex',
      settings: SETTINGS,
      people: [
        { owner: 'alex', name: 'Alex Example' },
        { owner: 'sam', name: 'Sam Example' },
      ],
      forecasts: [{}, {}],
    };

    const { result } = renderHook(() => usePlanGaps(base));
    await waitFor(() => expect(result.current).not.toBeNull());

    const flagged = (result.current ?? []).flatMap((gap) =>
      gap.kind === 'staleAccount' ? [[gap.name, gap.row.stale]] : []
    );
    // Sam's account is never called out of date on a ledger that did not load.
    expect(flagged).toEqual([['Alex Example · ISA', true]]);
    expect(result.current).toContainEqual({ kind: 'datesUnchecked' });
    warn.mockRestore();
  });

  it('says so, rather than claiming no gaps, when dates cannot be loaded', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.getLatestTransactionDates.mockRejectedValue(new Error('offline'));

    await renderDashboardCard();

    expect(
      screen
        .getByTestId('plan-status')
        .querySelector('[data-gap="datesUnchecked"]')
    ).toHaveTextContent('Some dates could not be loaded');
    expect(screen.queryByText(en.planStatus.noGaps)).toBeNull();
    warn.mockRestore();
  });

  it('links to the timeline of key dates once there is a result (#12081)', async () => {
    const { default: DashboardPlanStatus } =
      await import('@/components/DashboardPlanStatus');
    renderWithI18n(<DashboardPlanStatus />);
    await screen.findByTestId('plan-status-verdict');
    expect(screen.getByRole('link', { name: 'See key dates' })).toHaveAttribute(
      'href',
      '/pension/forecast?owner=alex#retirement-timeline'
    );
    cleanup();

    const { default: PensionForecast } =
      await import('@/pages/PensionForecast');
    renderWithI18n(<PensionForecast />, '/pension/forecast');
    const timeline = await screen.findByRole('region', {
      name: 'Key dates in this plan',
    });
    const card = within(screen.getByTestId('plan-status'));
    // Each names the page: <base href="/"> sends a bare "#..." to "/".
    expect(card.getByRole('link', { name: 'See key dates' })).toHaveAttribute(
      'href',
      `/pension/forecast#${timeline.id}`
    );
    for (const link of await card.findAllByRole('link', {
      name: 'Run readiness',
    })) {
      expect(link).toHaveAttribute(
        'href',
        '/pension/forecast#retirement-readiness-heading'
      );
    }
    cleanup();

    const { PlanStatusView } = await import('@/components/PlanStatusCard');
    renderWithI18n(
      <PlanStatusView state={{ kind: 'notRun' }} gaps={null} where="forecast" />
    );
    expect(
      screen.queryByRole('link', { name: 'See key dates' })
    ).not.toBeInTheDocument();
    // With no result yet the Tax Tools link stays, as before the note (#12191).
    expect(
      screen.getByRole('link', { name: 'Check allowances' })
    ).toHaveAttribute('href', '/tax-tools');
  });

  it('renders at once and fills in once the forecast arrives', async () => {
    let resolve: (value: unknown) => void = () => {};
    api.getPensionForecast.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      })
    );
    const { default: DashboardPlanStatus } =
      await import('@/components/DashboardPlanStatus');
    renderWithI18n(<DashboardPlanStatus />);
    expect(screen.getByTestId('plan-status-loading')).toBeInTheDocument();
    resolve(FORECAST);
    expect(
      await screen.findByTestId('plan-status-verdict')
    ).toBeInTheDocument();
  });

  it('says why there is no verdict when a percentage has no salary', async () => {
    api.getPensionSettings.mockResolvedValue({
      savings_basis: 'percent',
      savings_percent: 5,
    });
    const { default: DashboardPlanStatus } =
      await import('@/components/DashboardPlanStatus');
    renderWithI18n(<DashboardPlanStatus />);
    expect(await screen.findByText(/no salary is entered/)).toBeInTheDocument();
    expect(api.getPensionForecast).not.toHaveBeenCalled();
  });

  it('marks a result whose inputs have changed, and says when none has run', async () => {
    const { PlanStatusView } = await import('@/components/PlanStatusCard');
    const { unmount } = renderWithI18n(
      <PlanStatusView
        state={{ kind: 'ready', settings: {}, plan: null, people: [] }}
        gaps={[]}
        where="forecast"
        stale
      />
    );
    expect(screen.getByText(/inputs have changed/)).toBeInTheDocument();
    unmount();
    renderWithI18n(
      <PlanStatusView state={{ kind: 'notRun' }} gaps={null} where="forecast" />
    );
    expect(screen.getByText(/Press Forecast/)).toBeInTheDocument();
  });

  it('words a failed forecast as Pension Forecast does', async () => {
    api.getPensionForecast.mockRejectedValue(
      Object.assign(new Error('missing or invalid dob'), { status: 400 })
    );
    const { default: DashboardPlanStatus } =
      await import('@/components/DashboardPlanStatus');
    renderWithI18n(<DashboardPlanStatus />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "couldn't determine this owner's date of birth"
    );
  });
});

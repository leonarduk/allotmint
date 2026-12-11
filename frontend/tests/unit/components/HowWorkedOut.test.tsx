import '@/setupTests';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RouteContext, type RouteContextValue } from '@/contexts/route';
import type { Account, Holding } from '@/types';

const api = vi.hoisted(() => ({
  getOwners: vi.fn(),
  getPensionForecast: vi.fn(),
  getPensionProfile: vi.fn(),
  getPensionSettings: vi.fn(),
  getPortfolio: vi.fn(),
  getAllowances: vi.fn(),
  getRetirementReadinessLatest: vi.fn(),
  getRetirementReadinessHistory: vi.fn(),
  getMortgageProjection: vi.fn(),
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

import DashboardPlanStatus from '@/components/DashboardPlanStatus';
import PortfolioSummary, {
  computePortfolioTotals,
} from '@/components/PortfolioSummary';
import TaxTools from '@/pages/TaxTools';

const renderInRouter = (ui: ReactElement) =>
  render(
    <MemoryRouter>
      <RouteContext.Provider value={route as unknown as RouteContextValue}>
        {ui}
      </RouteContext.Provider>
    </MemoryRouter>
  );

const amount = (text: string | null | undefined) =>
  Number((text ?? '').replace(/[^0-9.-]/g, ''));

/** The body and footer cells of the table with this caption. */
function table(panel: HTMLElement, caption: RegExp | string) {
  const element = within(panel).getByRole('table', {
    name: caption,
    hidden: true,
  });
  const cells = (selector: string) =>
    [...element.querySelectorAll(selector)].map((row) =>
      [...row.querySelectorAll('td')].map((cell) => cell.textContent ?? '')
    );
  return { body: cells('tbody tr'), foot: cells('tfoot tr')[0] };
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** The value shown against a name in one of the panel's lists. */
const fact = (panel: HTMLElement, name: string) =>
  within(panel).getByText(name, { selector: 'dt' }).nextElementSibling!
    .textContent;

function open(testId: string) {
  fireEvent.click(
    screen.getByRole('button', { name: /^How this is worked out/ })
  );
  return screen.getByTestId(testId);
}

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

const holding = (overrides: Partial<Holding>): Holding => ({
  ticker: 'FUND.L',
  name: 'Example Fund',
  units: 10,
  market_value_gbp: 100,
  last_price_date: '2026-10-05',
  ...overrides,
});

const account = (
  owner: string,
  account_type: string,
  holdings: Holding[]
): Account => ({
  owner,
  account_type,
  currency: 'GBP',
  last_updated: '2026-10-01',
  value_estimate_gbp: sum(holdings.map((h) => h.market_value_gbp ?? 0)),
  holdings,
});

describe('total value working (#12098)', () => {
  const accounts = [
    account('alex', 'isa', [
      holding({ market_value_gbp: 1234.56 }),
      holding({ ticker: 'OLD.L', name: 'Old Fund', is_stale: true }),
      holding({ ticker: 'NOPE.L', name: 'No Price', market_value_gbp: null }),
    ]),
    account('sam', 'sipp', [
      holding({ market_value_gbp: 8000.4 }),
      holding({
        ticker: 'CASH.GBP',
        name: 'Cash',
        instrument_type: 'cash',
        market_value_gbp: -50,
        last_price_date: null,
      }),
    ]),
  ];

  const renderTotal = () =>
    renderInRouter(
      <PortfolioSummary
        totals={computePortfolioTotals(accounts)}
        gain={{
          '1d': { status: 'ok', gbp: 0, pct: 0, since: null },
          '1y': { status: 'ok', gbp: 0, pct: 0, since: null },
        }}
      />
    );

  it('is not built until the panel is opened', () => {
    renderTotal();
    expect(screen.queryByTestId('total-value-working')).toBeNull();
  });

  it('lists accounts and holdings that add up to the total shown', () => {
    renderTotal();
    const shown = amount(
      screen.getByText('Total value').nextElementSibling!.textContent
    );
    const panel = open('total-value-working');

    const added = table(panel, 'Accounts added up');
    expect(sum(added.body.map((row) => amount(row[2])))).toBeCloseTo(shown, 2);
    expect(amount(added.foot[2])).toBeCloseTo(shown, 2);

    const holdings = ['alex · ISA', 'sam · SIPP'].map((name) =>
      table(panel, name)
    );
    holdings.forEach((one, index) => {
      expect(sum(one.body.map((row) => amount(row[3])))).toBeCloseTo(
        amount(added.body[index][2]),
        2
      );
    });
    const [isa, sipp] = holdings;
    expect(isa.body.map((row) => row[2])).toEqual([
      '2026-10-05',
      '2026-10-05 (may be out of date)',
      '2026-10-05',
    ]);
    expect(isa.body[2][3]).toBe('Not priced: adds nothing');
    expect(sipp.body[1][2]).toBe('—');
    expect(within(panel).getByRole('link', { name: /^sam:/ })).toHaveAttribute(
      'href',
      '/accounts?owner=sam'
    );
  });
});

const pensionRows = [
  {
    date: '2026-05-01',
    account: 'SIPP',
    type: 'DEPOSIT',
    kind: 'personal_contribution',
    amount_gbp: 800,
    comments: 'Regular contribution',
  },
  {
    date: '2026-05-20',
    account: 'SIPP',
    type: 'DEPOSIT',
    kind: 'tax_relief',
    amount_gbp: 200,
    comments: null,
  },
];

describe('allowance used working (#12098)', () => {
  const renderAllowances = (allowances: object) => {
    api.getOwners.mockResolvedValue([{ owner: 'alex', accounts: ['isa'] }]);
    api.getPortfolio.mockResolvedValue({ accounts: [] });
    api.getAllowances.mockResolvedValue({
      owner: 'alex',
      tax_year: '2026-2027',
      planned_pension: null,
      allowances,
    });
    renderInRouter(<TaxTools section="allowances" />);
    return screen.findByTestId('allowance-context');
  };

  it('lists the counted rows, which add up to the used figure', async () => {
    await renderAllowances({
      ISA: {
        used: 4600,
        limit: 20000,
        remaining: 15400,
        counted_rows: [
          { ...pensionRows[0], account: 'ISA', kind: 'isa_subscription', amount_gbp: 5000 },
          { ...pensionRows[0], account: 'ISA', kind: 'isa_subscription', amount_gbp: -400 },
        ],
      },
      pension: {
        used: 1000,
        limit: 60000,
        remaining: 59000,
        counted_rows: pensionRows,
      },
    });
    const box = screen.getByTestId('allowance-context').parentElement!;
    const figure = within(box).getByText(/^Used /).textContent!;
    const panel = open('allowance-working');

    const added = table(panel, 'Allowances added up');
    expect(figure).toContain(added.foot[1]);
    expect(figure).toContain(added.foot[2]);
    expect(sum(added.body.map((row) => amount(row[1])))).toBe(
      amount(added.foot[1])
    );
    for (const [index, name] of [/^ISA:/, /^PENSION:/].entries()) {
      const counted = table(panel, name);
      expect(sum(counted.body.map((row) => amount(row[4])))).toBe(
        amount(added.body[index][1])
      );
      expect(amount(counted.foot[4])).toBe(amount(added.body[index][1]));
    }
    expect(within(panel).getByText('Tax relief')).toBeInTheDocument();
    expect(
      within(panel).getByText('Tax rules used: 2026-2027')
    ).toBeInTheDocument();
  });

  it('says when a manual figure or an older engine means no rows', async () => {
    await renderAllowances({
      ISA: { used: 100, limit: 20000, remaining: 19900, manual_override: true },
      pension: { used: 50, limit: 60000, remaining: 59950 },
    });
    const panel = open('allowance-working');
    expect(panel).toHaveTextContent(
      'ISA: a figure entered in the allowances file replaces the ledger total'
    );
    expect(panel).toHaveTextContent(
      'PENSION: the installed allowance engine cannot list the rows it counted'
    );
  });
});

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
  pension_pot_accounts: [
    {
      account_type: 'sipp',
      value_gbp: 150000,
      last_updated: '2026-09-30',
      price_date: '2026-10-05',
      unpriced_count: 0,
    },
    {
      account_type: 'workplace_pension',
      value_gbp: 50000,
      last_updated: '2026-08-31',
      price_date: null,
      unpriced_count: 1,
    },
  ],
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

describe('plan status verdict working (#12098)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 6));
    api.getOwners.mockResolvedValue([
      { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
    ]);
    api.getPensionSettings.mockResolvedValue(SETTINGS);
    api.getPensionProfile.mockResolvedValue({
      dob: '1975-06-15',
      current_age: 51,
      state_pension_age: 67,
    });
    api.getPensionForecast.mockResolvedValue(FORECAST);
    api.getPortfolio.mockResolvedValue({
      accounts: [
        account('alex', 'isa', [holding({ market_value_gbp: 90000 })]),
        account('alex', 'sipp', [holding({ market_value_gbp: 150000 })]),
      ],
    });
    const none = () =>
      Promise.reject(Object.assign(new Error('none'), { status: 404 }));
    api.getAllowances.mockImplementation(none);
    api.getRetirementReadinessLatest.mockImplementation(none);
    api.getRetirementReadinessHistory.mockImplementation(none);
    api.getMortgageProjection.mockImplementation(none);
  });

  async function openVerdict() {
    renderInRouter(<DashboardPlanStatus />);
    const verdict = (await screen.findByTestId('plan-status-verdict'))
      .textContent!;
    return { verdict, panel: open('plan-status-working') };
  }

  it('starts from the listed accounts and the pension accounts', async () => {
    const { panel } = await openVerdict();
    const savings = table(panel, 'Accounts counted as savings');
    expect(amount(savings.foot[3])).toBe(90000);
    expect(amount(fact(panel, 'ISAs and savings today'))).toBe(90000);
    const pot = table(panel, /pension accounts counted in the pot/);
    expect(amount(pot.foot[3])).toBe(amount(fact(panel, 'Pension pot today')));
    expect(pot.body[0][2]).toBe('2026-10-05');
    expect(pot.body[1][3]).toContain('1 holding not priced');
  });

  it('lists savings growth, so grown balances still follow', async () => {
    api.getPensionSettings.mockResolvedValue({
      ...SETTINGS,
      savings_growth_pct: 5,
    });
    const { panel } = await openVerdict();
    expect(fact(panel, 'Savings growth a year')).toBe('5%');
    expect(panel).toHaveTextContent('grows at 5% a year before inflation');
    const rows = table(panel, 'Year by year').body;
    let balance = amount(fact(panel, 'ISAs and savings today'));
    for (const row of rows) {
      balance += amount(row[4]) + amount(row[5]);
      expect(Math.abs(amount(row[6]) - balance)).toBeLessThan(1);
    }
    expect(rows.some((row) => amount(row[5]) > 0)).toBe(true);
  });

  it('shows the yearly rows the verdict was read from', async () => {
    const { verdict, panel } = await openVerdict();
    const years = table(panel, 'Year by year').body.map((row) => ({
      year: row[0],
      income: amount(row[1]),
      lump: amount(row[2]),
      spending: amount(row[3]),
      leftOver: amount(row[4]),
      savings: amount(row[5]),
    }));
    // Each year's savings follow from the start and the amounts listed.
    let balance = amount(fact(panel, 'ISAs and savings today'));
    for (const row of years) {
      expect(row.income + row.lump - row.spending).toBeCloseTo(row.leftOver, 1);
      balance += row.leftOver;
      expect(Math.abs(row.savings - balance)).toBeLessThan(1);
    }
    expect(years.some((row) => row.lump === 80000)).toBe(true);

    const runOut = years.find((row) => row.savings < -0.5);
    if (runOut) {
      expect(verdict).toContain(runOut.year);
    } else {
      const lowest = years.reduce((a, b) => (b.savings < a.savings ? b : a));
      expect(verdict).toContain(lowest.year);
      expect(verdict).toContain(
        new Intl.NumberFormat(undefined, {
          style: 'currency',
          currency: 'GBP',
          minimumFractionDigits: 2,
        }).format(Math.max(0, lowest.savings))
      );
    }
    expect(panel).toHaveTextContent('Tax rules used: 2026/27');
    expect(
      within(panel).getByRole('link', { name: /^Pension Forecast:/ })
    ).toHaveAttribute('href', '/pension/forecast');
  });
});

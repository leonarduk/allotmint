import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@/i18n';
import { getCashDrag, getOwners, setCashDragReserve } from '@/api';
import type {
  CashDragAccount,
  CashDragCandidate,
  CashDragFund,
  CashDragHistoryAccount,
  CashDragReport,
} from '@/lib/cashDrag';
import CashDrag from '@/pages/CashDrag';

vi.mock('@/api', () => ({
  getCashDrag: vi.fn(),
  getOwners: vi.fn(),
  setCashDragReserve: vi.fn(),
}));
vi.mock('@/AuthContext', () => ({ useAuth: () => ({ user: null }) }));

// Fictional rates and balances.
const candidate = (
  over: Partial<CashDragCandidate> = {}
): CashDragCandidate => ({
  id: 'saver',
  provider: 'Example Bank',
  product: 'Saver',
  rate_pct: 4,
  rate_basis: 'aer',
  rate_type: 'variable',
  bonus_end_date: null,
  access_note: '',
  source_url: 'https://rates.example/saver',
  as_of: '2026-11-20',
  example: true,
  stale: false,
  category: 'headline',
  reason: null,
  amount_gbp: 10000,
  over_maximum_gbp: 0,
  difference_gbp: 300,
  ...over,
});

const account = (over: Partial<CashDragAccount> = {}): CashDragAccount => ({
  account_id: 'savings',
  account: 'SAVINGS',
  wrapper: 'unwrapped',
  currency: 'GBP',
  provider: null,
  status: 'compared',
  uninvested_since: null,
  days_uninvested: null,
  current_rate_pct: 1,
  cash_gbp: 10000,
  foreign_cash_gbp: 0,
  reserve_gbp: 0,
  reserved_gbp: 0,
  scheduled_gbp: 0,
  comparable_gbp: 10000,
  candidates: [candidate()],
  best_rate_id: 'saver',
  difference_gbp: 300,
  platform_rates: [],
  platform_disagrees: null,
  rules: { in_force: [], upcoming: [] },
  ...over,
});

const historyAccount = (
  over: Partial<CashDragHistoryAccount> = {}
): CashDragHistoryAccount => ({
  account_id: 'savings',
  account: 'SAVINGS',
  wrapper: 'unwrapped',
  currency: 'GBP',
  provider: null,
  current_rate_pct: 1,
  reserve_gbp: 0,
  status: 'worked',
  balance_reason: null,
  days_balance_known: 300,
  days_balance_unknown: 65,
  days_compared: 250,
  days_without_listed_rate: 50,
  average_balance_gbp: 10000,
  foregone_gbp: 187.5,
  compared_with: [
    {
      rate_id: 'saver',
      provider: 'Example Bank',
      product: 'Saver',
      rate_pct: 4,
      from: '2026-03-01',
      to: '2026-11-07',
      days: 250,
      source_url: 'https://rates.example/history',
      as_of: '2026-11-20',
      example: true,
    },
  ],
  ...over,
});

const fund = (over: Partial<CashDragFund> = {}): CashDragFund => ({
  account_id: 'savings',
  account: 'SAVINGS',
  wrapper: 'unwrapped',
  currency: 'GBP',
  provider: null,
  ticker: 'EXMM.L',
  name: 'Example Money Market',
  value_gbp: 10000,
  yield_status: 'known',
  fund_yield: {
    ticker: 'EXMM.L',
    name: 'Example Money Market',
    yield_pct: 3,
    yield_basis: '7-day, net',
    source_url: 'https://rates.example/fund',
    as_of: '2026-11-25',
    example: true,
    age_days: 6,
  },
  status: 'compared',
  candidates: [candidate({ difference_gbp: 100 })],
  best_rate_id: 'saver',
  difference_gbp: 100,
  ...over,
});

const report = (
  accounts: CashDragAccount[],
  extra: Partial<CashDragReport> = {}
): CashDragReport => ({
  owner: 'alex',
  as_of: '2026-12-01',
  access: 'instant',
  rate_list: {
    error: null,
    overridden: true,
    max_age_days: 60,
    entries: 1,
    stale_entries: 0,
    has_examples: true,
  },
  bank_rate: null,
  plan_cash: { target: null, error: null },
  totals: {
    cash_gbp: 10000,
    reserved_gbp: 0,
    scheduled_gbp: 0,
    comparable_gbp: 10000,
    difference_gbp: 300,
    counted_gbp: 10000,
    accounts_counted: 1,
    accounts_rate_unknown: 0,
    accounts_not_counted: 0,
  },
  accounts,
  unvalued_accounts: [],
  funds: {
    totals: {
      value_gbp: null,
      funds: 0,
      funds_without_value: 0,
      funds_counted: 0,
      counted_value_gbp: 0,
      difference_gbp: null,
    },
    holdings: [],
  },
  history: {
    from: '2025-11-30',
    to: '2026-11-30',
    window_days: 365,
    totals: {
      foregone_gbp: null,
      accounts_counted: 0,
      accounts_not_counted: 0,
      accounts_partly_covered: 0,
    },
    accounts: [],
  },
  ...extra,
});

const renderPage = (url = '/') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <CashDrag />
    </MemoryRouter>
  );

describe('Cash drag page', () => {
  const reportMock = vi.mocked(getCashDrag);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOwners).mockResolvedValue([
      { owner: 'alex', accounts: ['savings'] },
    ] as never);
    vi.mocked(setCashDragReserve).mockResolvedValue({
      account: 'savings',
      amount_gbp: 4000,
    });
    reportMock.mockResolvedValue(report([account()]));
  });

  it('states the yearly difference with the source and its date', async () => {
    renderPage();

    expect(
      await screen.findByText(/At 4\.00% instead of 1\.00%/)
    ).toHaveTextContent(
      '£10,000.00 would earn £300.00 more over a year, before tax and charges'
    );
    const row = screen.getByTestId('cash-drag-rate-saver');
    expect(within(row).getByRole('link', { name: 'Source' })).toHaveAttribute(
      'href',
      'https://rates.example/saver'
    );
    expect(row).toHaveTextContent('read 2026-11-20');
    expect(row).toHaveTextContent('Example, not real');
  });

  it('never shows a bare zero when most accounts were left out', async () => {
    reportMock.mockResolvedValue(
      report([account()], {
        totals: {
          cash_gbp: 100000,
          reserved_gbp: 0,
          scheduled_gbp: 0,
          comparable_gbp: 100000,
          difference_gbp: 0,
          counted_gbp: 8500,
          accounts_counted: 1,
          accounts_rate_unknown: 2,
          accounts_not_counted: 4,
        },
      })
    );
    renderPage();

    const headline = await screen.findByTestId('cash-drag-totalDifference');
    expect(headline).toHaveTextContent(
      'Not computed for 4 of 5 accounts (£91,500.00 of the £100,000.00 to compare is left out)'
    );
    expect(headline).not.toHaveTextContent('£0.00');
    expect(
      screen.getByTestId('cash-drag-counted-difference')
    ).toHaveTextContent('1 counted account only: £0.00');
  });

  it('shows a separate uncounted indication from a fresh same-provider rate', async () => {
    const platform = {
      id: 'plat',
      provider: 'Example Platform',
      label: 'Cash interest',
      rate_pct: 3,
      source_url: 'https://rates.example/platform',
      as_of: '2026-11-25',
      stale: false,
      example: false,
    };
    const leftOut = account({
      account_id: 'sipp',
      account: 'SIPP',
      provider: 'Example Platform',
      current_rate_pct: 1,
      comparable_gbp: 50000,
      candidates: [],
      best_rate_id: null,
      difference_gbp: null,
      platform_rates: [
        platform,
        { ...platform, id: 'old', rate_pct: 9, stale: true },
        { ...platform, id: 'eg', rate_pct: 8, example: true },
      ],
    });
    reportMock.mockResolvedValue(
      report([account(), leftOut], {
        totals: {
          cash_gbp: 60000,
          reserved_gbp: 0,
          scheduled_gbp: 0,
          comparable_gbp: 60000,
          difference_gbp: 300,
          counted_gbp: 10000,
          accounts_counted: 1,
          accounts_rate_unknown: 0,
          accounts_not_counted: 1,
        },
      })
    );
    renderPage();

    const box = await screen.findByTestId('cash-drag-indication');
    expect(box).toHaveTextContent('up to £1,000.00 a year more');
    expect(box).toHaveTextContent('3.00%');
    expect(box).toHaveTextContent('read 2026-11-25');
    expect(box).toHaveTextContent('not a recommendation');
    expect(within(box).getByRole('link', { name: 'Source' })).toHaveAttribute(
      'href',
      'https://rates.example/platform'
    );
    expect(
      screen.getByTestId('cash-drag-counted-difference')
    ).toHaveTextContent('£300.00');
  });

  it('names the published provider when the account has none, and skips counted accounts', async () => {
    const platform = {
      id: 'plat',
      provider: 'Example Platform',
      label: 'Cash interest',
      rate_pct: 3,
      source_url: 'https://rates.example/platform',
      as_of: '2026-11-25',
      stale: false,
      example: false,
    };
    reportMock.mockResolvedValue(
      report([
        account({
          account_id: 'a',
          difference_gbp: null,
          provider: null,
          platform_rates: [platform],
        }),
        account({ account_id: 'b', platform_rates: [platform] }),
      ])
    );
    renderPage();

    const box = await screen.findByTestId('cash-drag-indication');
    expect(box).toHaveTextContent('Example Platform publishes 3.00%');
    expect(box).not.toHaveTextContent('null');
    expect(box.querySelectorAll('li')).toHaveLength(1);
  });

  it('shows no indication for stale-only rates, no balance or no recorded rate', async () => {
    const rate = {
      id: 'plat',
      provider: 'Example Platform',
      label: 'Cash interest',
      rate_pct: 3,
      source_url: 'https://rates.example/platform',
      as_of: '2026-11-25',
      stale: false,
      example: false,
    };
    const left = { difference_gbp: null, platform_rates: [rate] };
    reportMock.mockResolvedValue(
      report([
        account({
          account_id: 'a',
          ...left,
          platform_rates: [{ ...rate, stale: true }],
        }),
        account({ account_id: 'b', ...left, comparable_gbp: 0 }),
        account({ account_id: 'c', ...left, current_rate_pct: null }),
      ])
    );
    renderPage();
    await screen.findByTestId('cash-drag-totalDifference');
    expect(screen.queryByTestId('cash-drag-indication')).toBeNull();
  });

  it('shows no indication when no fresh same-provider rate beats the recorded one', async () => {
    reportMock.mockResolvedValue(
      report([
        account({
          difference_gbp: null,
          platform_rates: [
            {
              id: 'low',
              provider: 'Example Platform',
              label: 'Cash interest',
              rate_pct: 0.5,
              source_url: 'https://rates.example/platform',
              as_of: '2026-11-25',
              stale: false,
              example: false,
            },
          ],
        }),
      ])
    );
    renderPage();
    await screen.findByTestId('cash-drag-totalDifference');
    expect(screen.queryByTestId('cash-drag-indication')).toBeNull();
  });

  it('estimates from the non-drawdown rate, never the drawdown one', async () => {
    const rate = {
      id: 'sipp',
      provider: 'Example Platform',
      label: 'SIPP cash',
      rate_pct: 2.32,
      source_url: 'https://rates.example/platform',
      as_of: '2026-11-25',
      stale: false,
      example: false,
      drawdown_only: false,
    };
    const drawdown = {
      ...rate,
      id: 'drawdown',
      label: 'SIPP drawdown cash',
      rate_pct: 2.53,
      drawdown_only: true,
    };
    reportMock.mockResolvedValue(
      report([
        account({
          account_id: 'a',
          current_rate_pct: 2,
          comparable_gbp: 100000,
          difference_gbp: null,
          platform_rates: [rate, drawdown],
        }),
        account({
          account_id: 'b',
          difference_gbp: null,
          platform_rates: [drawdown],
        }),
      ])
    );
    renderPage();

    const box = await screen.findByTestId('cash-drag-indication');
    expect(box).toHaveTextContent('up to £320.00 a year more');
    expect(box).toHaveTextContent('2.32%');
    expect(box).not.toHaveTextContent('2.53%');
    expect(box.querySelectorAll('li')).toHaveLength(1);
  });

  it('says not computed with no counted figure when nothing could be compared', async () => {
    reportMock.mockResolvedValue(
      report([account()], {
        totals: {
          cash_gbp: 50000,
          reserved_gbp: 0,
          scheduled_gbp: 0,
          comparable_gbp: 50000,
          difference_gbp: null,
          counted_gbp: 0,
          accounts_counted: 0,
          accounts_rate_unknown: 2,
          accounts_not_counted: 2,
        },
      })
    );
    renderPage();

    expect(
      await screen.findByTestId('cash-drag-totalDifference')
    ).toHaveTextContent('Not computed for 2 of 2 accounts');
    expect(screen.queryByTestId('cash-drag-counted-difference')).toBeNull();
  });

  it('labels a row with no worked-out difference instead of a dash', async () => {
    reportMock.mockResolvedValue(
      report([
        account({
          candidates: [
            candidate({
              id: 'other',
              category: 'headline',
              difference_gbp: null,
            }),
          ],
        } as never),
      ])
    );
    renderPage();

    expect(await screen.findByTestId('cash-drag-rate-other')).toHaveTextContent(
      'Not counted: no difference worked out'
    );
  });

  describe('default owner (#11735)', () => {
    const household = [
      { owner: 'kid', accounts: ['a'], is_child: true },
      { owner: 'pat', accounts: ['b'], is_primary: true },
      { owner: 'sam', accounts: ['c'] },
    ];

    it('opens on the primary owner, not the first alphabetically', async () => {
      vi.mocked(getOwners).mockResolvedValue(household as never);
      renderPage();

      await waitFor(() => expect(reportMock).toHaveBeenCalled());
      expect(reportMock.mock.calls.every(([o]) => o === 'pat')).toBe(true);
      expect(screen.getByRole('combobox', { name: /Account holder/ })).toHaveValue(
        'pat'
      );
    });

    it('falls back to the first adult when no owner is primary or matches the user', async () => {
      vi.mocked(getOwners).mockResolvedValue([
        { owner: 'kid', accounts: ['a'], is_child: true },
        { owner: 'pat', accounts: ['b'] },
        { owner: 'sam', accounts: ['c'] },
      ] as never);
      renderPage();

      await waitFor(() => expect(reportMock).toHaveBeenCalled());
      expect(reportMock.mock.calls.every(([o]) => o === 'pat')).toBe(true);
      expect(screen.getByRole('combobox', { name: /Account holder/ })).toHaveValue(
        'pat'
      );
    });

    it('lets a routed owner win over the default', async () => {
      vi.mocked(getOwners).mockResolvedValue(household as never);
      renderPage('/?owner=sam');

      await waitFor(() => expect(reportMock).toHaveBeenCalled());
      expect(reportMock.mock.calls.every(([o]) => o === 'sam')).toBe(true);
      expect(screen.getByRole('combobox', { name: /Account holder/ })).toHaveValue(
        'sam'
      );
    });

    it('never fetches with an empty owner', async () => {
      vi.mocked(getOwners).mockResolvedValue(household as never);
      renderPage();

      await screen.findByTestId('viewing-owner');
      await waitFor(() => expect(reportMock).toHaveBeenCalled());
      expect(reportMock.mock.calls.length).toBeGreaterThan(0);
      expect(reportMock.mock.calls.every(([o]) => o !== '')).toBe(true);
    });
  });

  it('shows the owner being viewed', async () => {
    renderPage();

    expect(await screen.findByTestId('viewing-owner')).toHaveTextContent(
      'Viewing: alex'
    );
  });

  it('shows an unrecorded rate as unknown and prompts to add it', async () => {
    reportMock.mockResolvedValue(
      report([
        account({
          status: 'rate_unknown',
          current_rate_pct: null,
          difference_gbp: null,
          best_rate_id: null,
          candidates: [candidate({ difference_gbp: null })],
        }),
      ])
    );

    renderPage();

    expect(
      await screen.findByTestId('cash-drag-savings-currentRate')
    ).toHaveTextContent('Unknown');
    expect(screen.getByRole('link', { name: 'Add the rate' })).toHaveAttribute(
      'href',
      '/accounts?owner=alex&account=savings'
    );
    expect(screen.queryByText(/0\.00%/)).not.toBeInTheDocument();
  });

  it('lists rates that need a pension transfer separately', async () => {
    reportMock.mockResolvedValue(
      report([
        account({
          wrapper: 'sipp',
          difference_gbp: null,
          best_rate_id: null,
          candidates: [
            candidate({
              category: 'pension_transfer',
              reason: 'pension_transfer',
            }),
          ],
        }),
      ])
    );

    renderPage();

    expect(
      await screen.findByText(
        'In another pension (needs a pension transfer; never counted)'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText('Comparable rates')).not.toBeInTheDocument();
  });

  it('saves a reserve and reloads the report', async () => {
    renderPage();

    fireEvent.change(
      await screen.findByLabelText('Cash held on purpose in SAVINGS (GBP)'),
      {
        target: { value: '4000' },
      }
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(setCashDragReserve).toHaveBeenCalledWith('alex', 'savings', 4000)
    );
    await waitFor(() => expect(reportMock).toHaveBeenCalledTimes(2));
  });

  it('asks for the chosen access type', async () => {
    renderPage();
    await screen.findByText(/would earn/);

    fireEvent.change(screen.getByLabelText('Access'), {
      target: { value: 'fixed' },
    });

    await waitFor(() =>
      expect(reportMock).toHaveBeenCalledWith('alex', 'fixed')
    );
  });

  it('shows interest foregone with the days it covers and where each rate was read', async () => {
    const worked = historyAccount();
    reportMock.mockResolvedValue(
      report([account()], {
        history: {
          from: '2025-11-30',
          to: '2026-11-30',
          window_days: 365,
          totals: {
            foregone_gbp: 187.5,
            accounts_counted: 1,
            accounts_not_counted: 0,
            accounts_partly_covered: 1,
          },
          accounts: [worked],
        },
      })
    );

    renderPage();

    expect(
      await screen.findByTestId('cash-drag-history-total')
    ).toHaveTextContent('£187.50');
    expect(screen.getByTestId('cash-drag-history-savings')).toHaveTextContent(
      'Interest foregone: £187.50 over the 250 days compared.'
    );
    expect(
      screen.getByText(
        /250 of 365 days compared\. Balance unknown on 65; no listed rate known on 50\./
      )
    ).toBeInTheDocument();
    const run = screen.getByText(/Example Bank: Saver at 4\.00% for 250 days/);
    expect(
      within(run.closest('li') as HTMLElement).getByRole('link', {
        name: 'Source',
      })
    ).toHaveAttribute('href', 'https://rates.example/history');
  });

  it('never shows unknown history as zero', async () => {
    reportMock.mockResolvedValue(
      report([account()], {
        history: {
          from: '2025-11-30',
          to: '2026-11-30',
          window_days: 365,
          totals: {
            foregone_gbp: null,
            accounts_counted: 0,
            accounts_not_counted: 2,
            accounts_partly_covered: 0,
          },
          accounts: [
            historyAccount({
              status: 'balance_unknown',
              balance_reason: 'does_not_match_balance',
              foregone_gbp: null,
              days_compared: 0,
              days_balance_known: 0,
              days_balance_unknown: 365,
              days_without_listed_rate: null,
              average_balance_gbp: null,
              compared_with: [],
            }),
            historyAccount({
              account_id: 'isa',
              account: 'ISA',
              status: 'rate_unknown',
              current_rate_pct: null,
              foregone_gbp: null,
              days_compared: 0,
              days_without_listed_rate: null,
              compared_with: [],
            }),
          ],
        },
      })
    );

    renderPage();

    expect(
      await screen.findByTestId('cash-drag-history-total')
    ).toHaveTextContent('Unknown');
    expect(screen.getByTestId('cash-drag-history-savings')).toHaveTextContent(
      'its ledger does not add up to the cash held today'
    );
    expect(screen.getByTestId('cash-drag-history-isa')).toHaveTextContent(
      'No interest rate is recorded'
    );
    expect(screen.queryByText(/£0\.00/)).not.toBeInTheDocument();
  });

  it('counts held money market funds and compares one with a cited yield', async () => {
    reportMock.mockResolvedValue(
      report([account()], {
        funds: {
          totals: {
            value_gbp: 15000,
            funds: 2,
            funds_without_value: 0,
            funds_counted: 1,
            counted_value_gbp: 10000,
            difference_gbp: 100,
          },
          holdings: [
            fund(),
            fund({
              ticker: 'OTHER.L',
              name: 'Other Fund',
              value_gbp: 5000,
              yield_status: 'unknown',
              fund_yield: null,
              status: 'yield_unknown',
              candidates: [],
              best_rate_id: null,
              difference_gbp: null,
            }),
          ],
        },
      })
    );

    renderPage();

    expect(
      await screen.findByTestId('cash-drag-funds-totals')
    ).toHaveTextContent(
      'Held: £15,000.00 in 2 fund(s). Compared: 1 (£10,000.00). Difference a year: £100.00.'
    );
    const compared = screen.getByTestId('cash-drag-fund-savings-EXMM.L');
    expect(compared).toHaveTextContent('3.00% (7-day, net)');
    expect(
      within(compared).getByRole('link', { name: 'Source' })
    ).toHaveAttribute('href', 'https://rates.example/fund');
    const unknown = screen.getByTestId('cash-drag-fund-savings-OTHER.L');
    expect(unknown).toHaveTextContent('Unknown: no cited yield in the list');
    expect(unknown).toHaveTextContent('Not compared: yield unknown.');
    expect(unknown).not.toHaveTextContent('£0.00');
  });

  it('reports a failed load', async () => {
    reportMock.mockRejectedValue(new Error('boom'));

    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load the report: boom'
    );
  });
});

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

const report = (accounts: CashDragAccount[]): CashDragReport => ({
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
});

const renderPage = () => render(<CashDrag />, { wrapper: MemoryRouter });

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

  it('reports a failed load', async () => {
    reportMock.mockRejectedValue(new Error('boom'));

    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load the report: boom'
    );
  });
});

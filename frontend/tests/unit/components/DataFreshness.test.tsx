import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getBotRuns,
  getLatestTransactionDates,
  recordBalanceCheck,
} from '@/api';
import DataFreshness from '@/components/DataFreshness';
import { configContext, useConfig } from '@/ConfigContext';
import { resetBalanceChecks } from '@/hooks/useBalanceChecks';
import { localDateISO } from '@/lib/date';
import type { Account } from '@/types';

vi.mock('@/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api')>()),
  getBotRuns: vi.fn(),
  getLatestTransactionDates: vi.fn(),
  recordBalanceCheck: vi.fn(),
}));

const daysAgo = (days: number) =>
  localDateISO(new Date(Date.now() - days * 86_400_000));

const account = (type: string, updated: string): Account =>
  ({
    owner: 'alice',
    account_type: type,
    currency: 'GBP',
    last_updated: updated,
    value_estimate_gbp: 100,
    holdings: [{ ticker: 'AAA.L', name: 'AAA', units: 1 }],
  }) as Account;

const accounts = [account('isa', daysAgo(3)), account('sipp', daysAgo(200))];

const renderList = (list: Account[] = accounts) =>
  render(
    <MemoryRouter initialEntries={['/?group=all']}>
      <DataFreshness accounts={list} ownerName={() => 'Alice'} />
    </MemoryRouter>
  );

const row = (key: string) => screen.findByTestId(`freshness-${key}`);

function AccountsPageOff({ children }: { children: ReactNode }) {
  const config = useConfig();
  return (
    <configContext.Provider value={{ ...config, disabledTabs: ['accounts'] }}>
      {children}
    </configContext.Provider>
  );
}

describe('DataFreshness', () => {
  beforeEach(() => {
    resetBalanceChecks();
    vi.mocked(recordBalanceCheck).mockReset();
    vi.mocked(getLatestTransactionDates).mockResolvedValue({});
    vi.mocked(getBotRuns).mockResolvedValue([
      {
        id: 'r1',
        bot_id: 'statement-reconciliation',
        trigger: 'event',
        status: 'ok',
        owner: 'alice',
        started_at: new Date().toISOString(),
        report: { account: 'isa', differences: 0 },
      },
    ]);
  });

  it('lists a fresh account without flags', async () => {
    renderList();

    const fresh = await row('alice:isa');
    expect(within(fresh).getByText(daysAgo(3))).toBeInTheDocument();
    expect(within(fresh).getByText('Recent')).toBeInTheDocument();
    expect(within(fresh).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByTestId('freshness-summary')).toHaveTextContent(
      '1 account is flagged.'
    );
  });

  it('flags a stale, never-reconciled account with links to update it', async () => {
    renderList();

    const old = await row('alice:sipp');
    expect(within(old).getByText('Out of date')).toBeInTheDocument();
    expect(
      within(old).getByText('No reconciliation on record')
    ).toBeInTheDocument();
    expect(
      within(old).getByRole('link', { name: 'Update Alice · SIPP' })
    ).toHaveAttribute('href', '/accounts?owner=alice&account=sipp');
    expect(
      within(old).getByRole('link', {
        name: 'Reconcile a statement for Alice · SIPP',
      })
    ).toHaveAttribute('href', '/?group=all&owner=alice&reconcile=sipp');
  });

  it('sends Update to the Dashboard when the accounts page is off', async () => {
    render(
      <MemoryRouter initialEntries={['/?group=all&account=isa']}>
        <AccountsPageOff>
          <DataFreshness accounts={accounts} ownerName={() => 'Alice'} />
        </AccountsPageOff>
      </MemoryRouter>
    );

    const old = await row('alice:sipp');
    expect(
      within(old).getByRole('link', { name: 'Update Alice · SIPP' })
    ).toHaveAttribute('href', '/?group=all&owner=alice');
  });

  const askAboutSipp = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(
      await screen.findByRole('button', {
        name: 'Balance checked today for Alice · SIPP',
      })
    );
  };

  it('clears an account once its recorded balance is confirmed', async () => {
    const user = userEvent.setup();
    renderList();
    await askAboutSipp(user);
    const old = await row('alice:sipp');
    expect(old).toHaveTextContent('Recorded balance: £100.00.');
    expect(recordBalanceCheck).not.toHaveBeenCalled();

    await user.click(
      within(old).getByRole('button', { name: 'Yes, it matches' })
    );

    expect(recordBalanceCheck).toHaveBeenCalledWith(
      'alice',
      'sipp',
      daysAgo(0)
    );
    expect(within(old).getByText(`${daysAgo(0)} (balance)`)).toBeVisible();
    expect(within(old).getByText('Recent')).toBeInTheDocument();
    expect(screen.getByTestId('freshness-summary')).toHaveTextContent(
      'No account is flagged.'
    );
  });

  it('shows the reconciliation date when it is newer than the balance check', async () => {
    renderList([{ ...accounts[0], balance_checked: daysAgo(10) }]);

    const fresh = await row('alice:isa');
    expect(within(fresh).getByText(daysAgo(0))).toBeInTheDocument();
    expect(within(fresh).queryByText(/\(balance\)/)).toBeNull();
  });

  it('asks about a foreign account in its own currency', async () => {
    const user = userEvent.setup();
    const dollars = {
      ...accounts[1],
      currency: 'USD',
      value_estimate_gbp: 80,
      holdings: [{ ticker: 'CASH.USD', units: 100, market_value_gbp: 80 }],
    } as Account;
    renderList([dollars]);

    await askAboutSipp(user);

    expect(await row('alice:sipp')).toHaveTextContent(
      'Recorded balance: $100.00.'
    );
  });

  it('quotes one pounds figure for a foreign account holding no cash', async () => {
    const user = userEvent.setup();
    const invested = { ...accounts[1], currency: 'USD' } as Account;
    renderList([invested]);

    await askAboutSipp(user);

    expect(await row('alice:sipp')).toHaveTextContent(
      'Recorded balance: £100.00.'
    );
  });

  it('quotes the pounds total when cash outweighs the account', async () => {
    const user = userEvent.setup();
    const shorted = {
      ...accounts[1],
      currency: 'USD',
      value_estimate_gbp: 50,
      holdings: [{ ticker: 'CASH.USD', units: 100, market_value_gbp: 80 }],
    } as Account;
    renderList([shorted]);

    await askAboutSipp(user);

    expect(await row('alice:sipp')).toHaveTextContent(
      'Recorded balance: £50.00.'
    );
  });

  it('stores nothing when the confirmation is cancelled', async () => {
    const user = userEvent.setup();
    renderList();
    await askAboutSipp(user);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(recordBalanceCheck).not.toHaveBeenCalled();
    expect(await row('alice:sipp')).toHaveTextContent('Out of date');
  });

  it('keeps the flag and says so when the check cannot be saved', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(recordBalanceCheck).mockRejectedValue(new Error('offline'));
    const user = userEvent.setup();
    renderList();
    await askAboutSipp(user);

    await user.click(screen.getByRole('button', { name: 'Yes, it matches' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'could not be saved'
    );
    expect(await row('alice:sipp')).toHaveTextContent('Out of date');
    warn.mockRestore();
  });

  it('says so, and flags nothing, when the dates cannot be loaded', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(getLatestTransactionDates).mockRejectedValue(
      new Error('offline')
    );
    vi.mocked(getBotRuns).mockRejectedValue(new Error('offline'));
    renderList();

    expect(await screen.findByRole('status')).toHaveTextContent(
      'could not be loaded'
    );
    expect(screen.queryByText('Out of date')).not.toBeInTheDocument();
    expect(
      screen.queryByText('No reconciliation on record')
    ).not.toBeInTheDocument();
    warn.mockRestore();
  });

  it('renders nothing and requests nothing without accounts', () => {
    vi.mocked(getBotRuns).mockClear();
    vi.mocked(getLatestTransactionDates).mockClear();
    const { container } = renderList([]);

    expect(container).toBeEmptyDOMElement();
    expect(getBotRuns).not.toHaveBeenCalled();
    expect(getLatestTransactionDates).not.toHaveBeenCalled();
  });

  it('reloads the dates when the portfolio is fetched again', async () => {
    vi.mocked(getLatestTransactionDates).mockClear();
    const tree = (list: Account[]) => (
      <MemoryRouter>
        <DataFreshness accounts={list} ownerName={() => 'Alice'} />
      </MemoryRouter>
    );
    const { rerender } = render(tree(accounts));
    await row('alice:sipp');

    // An import or edit refetches the portfolio, giving a new array.
    rerender(tree([...accounts]));

    await vi.waitFor(() =>
      expect(getLatestTransactionDates).toHaveBeenCalledTimes(2)
    );
  });

  it('does not request again when only a filter changes', async () => {
    vi.mocked(getBotRuns).mockClear();
    vi.mocked(getLatestTransactionDates).mockClear();
    const tree = (accountType: string | null) => (
      <MemoryRouter initialEntries={['/?group=all']}>
        <DataFreshness
          accounts={accounts}
          accountType={accountType}
          ownerName={() => 'Alice'}
        />
      </MemoryRouter>
    );
    const { rerender } = render(tree(null));
    await row('alice:sipp');

    rerender(tree('isa'));

    expect(screen.queryByTestId('freshness-alice:sipp')).toBeNull();
    expect(getBotRuns).toHaveBeenCalledTimes(1);
    expect(getLatestTransactionDates).toHaveBeenCalledTimes(1);
  });
});

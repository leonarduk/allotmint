import { describe, expect, it } from 'vitest';

import type { BotRun } from '@/api';
import {
  buildAccountFreshness,
  latestTransactionDates,
  reconciliationDates,
} from '@/lib/dataFreshness';
import type { Account, Transaction } from '@/types';

const TODAY = '2026-06-30';

const account = (
  lastUpdated: string | null,
  overrides: Partial<Account> = {}
): Account =>
  ({
    owner: 'alice',
    account_type: 'isa',
    currency: 'GBP',
    last_updated: lastUpdated,
    value_estimate_gbp: 100,
    holdings: [{ ticker: 'AAA.L', name: 'AAA', units: 1 }],
    ...overrides,
  }) as Account;

const tx = (date: string, extra: Partial<Transaction> = {}): Transaction =>
  ({
    owner: 'alice',
    account: 'isa',
    date,
    type: 'BUY',
    ...extra,
  }) as Transaction;

const run = (
  day: string,
  report: Record<string, unknown> = { account: 'isa', differences: 0 },
  overrides: Partial<BotRun> = {}
): BotRun => ({
  id: day,
  bot_id: 'statement-reconciliation',
  trigger: 'event',
  status: 'ok',
  owner: 'alice',
  started_at: `${day}T12:00:00Z`,
  finished_at: `${day}T12:00:00Z`,
  report,
  ...overrides,
});

const build = (
  acct: Account,
  transactions: Transaction[] = [],
  runs: BotRun[] | null = []
) =>
  buildAccountFreshness({
    accounts: [acct],
    transactions: new Map([['alice', latestTransactionDates(transactions, TODAY)]]),
    runs,
    staleAfterDays: 45,
    today: TODAY,
  })[0];

describe('buildAccountFreshness', () => {
  it('ignores a future-dated latest transaction in its input', () => {
    const [row] = buildAccountFreshness({
      accounts: [account('2026-01-01')],
      transactions: new Map([['alice', new Map([['alice:isa', '2099-01-01']])]]),
      runs: [],
      staleAfterDays: 45,
      today: TODAY,
    });
    expect(row.latestTransaction).toBeNull();
  });

  it('flags nothing on a recently updated, reconciled account', () => {
    const row = build(
      account('2026-06-20'),
      [tx('2026-06-10')],
      [run('2026-06-01')]
    );

    expect(row).toMatchObject({
      holdingsUpdated: '2026-06-20',
      latestTransaction: '2026-06-10',
      lastReconciliation: '2026-06-01',
      stale: false,
      neverReconciled: false,
    });
  });

  it('flags an account only once the threshold has passed', () => {
    // 45 days before TODAY.
    expect(build(account('2026-05-16')).stale).toBe(false);
    expect(build(account('2026-05-15')).stale).toBe(true);
  });

  it('counts a recent transaction or difference-free reconciliation', () => {
    const old = account('2026-01-01');

    expect(build(old, [tx('2026-06-01')]).stale).toBe(false);
    expect(build(old, [], [run('2026-06-01')]).stale).toBe(false);
    // Differences mean the data may still be wrong.
    const different = build(
      old,
      [],
      [run('2026-06-01', { account: 'isa', differences: 2 })]
    );
    expect(different).toMatchObject({
      stale: true,
      lastReconciliation: '2026-06-01',
      neverReconciled: false,
    });
  });

  it('flags an account with no reconciliation on record', () => {
    const row = build(account('2026-06-20'));

    expect(row).toMatchObject({ stale: false, neverReconciled: true });
  });

  it('counts a balance check like a reconciliation (#12183)', () => {
    const row = build(account('2026-01-01', { balance_checked: '2026-06-29' }));

    expect(row).toMatchObject({
      stale: false,
      neverReconciled: false,
      balanceChecked: '2026-06-29',
      lastChecked: '2026-06-29',
    });
  });

  it('flags an old balance check as stale, and ignores a future one', () => {
    expect(
      build(account('2026-01-01', { balance_checked: '2026-01-02' }))
    ).toMatchObject({ stale: true, neverReconciled: false });
    expect(
      build(account('2026-01-01', { balance_checked: '2026-07-15' }))
    ).toMatchObject({ balanceChecked: null, neverReconciled: true });
  });

  it('flags an account with no dates at all as stale', () => {
    expect(build(account(null)).stale).toBe(true);
  });

  it('does not flag an empty or closed account', () => {
    for (const holdings of [
      [],
      [{ ticker: 'CASH.GBP', name: 'Cash', units: 0, market_value_gbp: 0 }],
    ]) {
      const row = build(account('2020-01-01', { holdings }));
      expect(row).toMatchObject({
        hasHoldings: false,
        stale: false,
        neverReconciled: false,
      });
    }
  });

  it('does not flag on dates that failed to load', () => {
    const [row] = buildAccountFreshness({
      accounts: [account('2020-01-01')],
      transactions: new Map(),
      runs: null,
      staleAfterDays: 45,
      today: TODAY,
    });

    expect(row).toMatchObject({
      transactionsLoaded: false,
      stale: false,
      neverReconciled: false,
    });
  });
});

describe('latestTransactionDates', () => {
  it('ignores future-dated rows and rows the app generated', () => {
    const rows = [
      tx('2026-03-01'),
      tx('2026-07-15'),
      tx('2026-06-01', { synthetic: true }),
      tx('2026-06-02', { estimated: true }),
      tx('2026-06-03', { cost_estimate: true }),
      tx('2026-06-04', { generated_interest: true }),
    ];

    expect(latestTransactionDates(rows, TODAY).get('alice:isa')).toBe(
      '2026-03-01'
    );
  });
});

describe('reconciliationDates', () => {
  it('takes successful runs only and matches accounts ignoring case', () => {
    const found = reconciliationDates(
      [
        run('2026-06-05', { account: 'ISA', differences: 3 }),
        run('2026-04-01'),
        run('2026-06-20', { account: 'isa' }, { status: 'failed' }),
        run('2026-06-21', { account: 'isa' }, { status: 'partial' }),
        // Recorded before runs named the account.
        run('2026-06-22', { differences: 0 }),
      ],
      TODAY
    );

    expect(Array.from(found)).toEqual([
      ['alice:isa', { latest: '2026-06-05', latestClean: '2026-04-01' }],
    ]);
  });

  it('skips a run that names no owner', () => {
    const found = reconciliationDates(
      [run('2026-06-05', undefined, { owner: null })],
      TODAY
    );

    expect(found.size).toBe(0);
  });

  it('ignores a future-dated run', () => {
    const row = build(account('2026-01-01'), [], [run('2026-07-15')]);

    expect(row).toMatchObject({
      lastReconciliation: null,
      stale: true,
      neverReconciled: true,
    });
  });

  it('dates a run with no finish time from when it started', () => {
    const found = reconciliationDates(
      [run('2026-06-05', undefined, { finished_at: null })],
      TODAY
    );

    expect(found.get('alice:isa')?.latest).toBe('2026-06-05');
  });
});

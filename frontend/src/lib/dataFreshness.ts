import type { BotRun } from '../api';
import type { Account, Transaction } from '../types';
import { localDateISO } from './date';

/**
 * How fresh each account's data is (#12075): when its holdings were last
 * updated, its latest recorded transaction, its last statement reconciliation
 * and balance check (#12183), and which accounts to flag. Dates are ``YYYY-MM-DD``.
 */

/** Used when ``data_stale_after_days`` is not set. */
export const DEFAULT_STALE_AFTER_DAYS = 45;

/** The Dashboard section that lists the accounts, for links to it. */
export const DATA_FRESHNESS_ID = 'data-freshness';

export const RECONCILIATION_BOT_ID = 'statement-reconciliation';

/** An account's identity across the portfolio, the ledger and run records. */
export const accountKey = (owner: string, account: string): string =>
  `${owner}:${account}`.toLowerCase();

export type Reconciliation = {
  latest: string;
  /** The latest one that matched with no differences, so the data was right then. */
  latestClean: string | null;
};

export type AccountFreshness = {
  key: string;
  owner: string;
  account: Account;
  holdingsUpdated: string | null;
  latestTransaction: string | null;
  /** False when this owner's transactions could not be loaded. */
  transactionsLoaded: boolean;
  lastReconciliation: string | null;
  /** When the owner last confirmed the recorded balance (#12183). */
  balanceChecked: string | null;
  /** The later of the reconciliation and the balance check. */
  lastChecked: string | null;
  /** False when the run history could not be loaded. */
  reconciliationsLoaded: boolean;
  hasHoldings: boolean;
  stale: boolean;
  neverReconciled: boolean;
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}/;

const isoDay = (value: string | null | undefined): string | null =>
  value && ISO_DATE_RE.test(value) ? value.slice(0, 10) : null;

const laterOf = (a: string | null, b: string | null): string | null => {
  if (a === null) return b;
  if (b === null) return a;
  return a > b ? a : b;
};

// Rows the app wrote itself (balancing rows, dividend and cost estimates,
// generated interest) say nothing about when the account was last updated.
const isRecordedActivity = (tx: Transaction): boolean =>
  !tx.synthetic && !tx.estimated && !tx.cost_estimate && !tx.generated_interest;

/** The latest recorded transaction date per account, ignoring future-dated rows. */
export function latestTransactionDates(
  transactions: Transaction[],
  today: string
): Map<string, string> {
  const latest = new Map<string, string>();
  for (const tx of transactions) {
    const day = isoDay(tx.date);
    if (!day || day > today || !isRecordedActivity(tx)) continue;
    const key = accountKey(tx.owner, tx.account);
    if (day > (latest.get(key) ?? '')) latest.set(key, day);
  }
  return latest;
}

/**
 * Successful reconciliations per account from the bot's run history. A run
 * that read no rows ("partial") or failed reconciled nothing. A future-dated
 * run (a wrong clock) is ignored, so it cannot make old data look fresh.
 */
export function reconciliationDates(
  runs: BotRun[],
  today: string
): Map<string, Reconciliation> {
  const found = new Map<string, Reconciliation>();
  for (const run of runs) {
    const account = run.report?.account;
    if (run.status !== 'ok' || !run.owner || typeof account !== 'string') {
      continue;
    }
    const day = localDateISO(new Date(run.finished_at ?? run.started_at));
    if (day > today) continue;
    const key = accountKey(run.owner, account);
    const known = found.get(key);
    found.set(key, {
      latest: laterOf(known?.latest ?? null, day) ?? day,
      latestClean: laterOf(
        known?.latestClean ?? null,
        run.report?.differences === 0 ? day : null
      ),
    });
  }
  return found;
}

/** False for an empty or closed account: no units or value left in anything. */
export function hasOpenHoldings(account: Account): boolean {
  return (account.holdings ?? []).some(
    (h) =>
      Math.abs(h.units ?? 0) > 1e-6 ||
      Math.abs(h.market_value_gbp ?? 0) >= 0.005
  );
}

const daysBefore = (today: string, days: number): string => {
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
};

type Input = {
  accounts: Account[];
  /** Latest transaction date per account key, per owner (lower-case); a failed owner is absent. */
  transactions: Map<string, Map<string, string>>;
  /** Null when the run history could not be loaded. */
  runs: BotRun[] | null;
  staleAfterDays: number;
  today: string;
};

/**
 * One row per account. Stale means nothing has confirmed the data within the
 * threshold: no holding update, transaction, balance check or difference-free
 * reconciliation.
 * Nothing is flagged on dates that failed to load, or for an account with no
 * holdings.
 */
export function buildAccountFreshness({
  accounts,
  transactions,
  runs,
  staleAfterDays,
  today,
}: Input): AccountFreshness[] {
  const transactionDates = new Map<string, string>();
  for (const dates of transactions.values()) {
    // The server already applies the cutoff; keep it here too so a future-dated
    // entry (a wrong clock, a stale cache) can never make old data look fresh.
    for (const [key, day] of dates) {
      if (day <= today) transactionDates.set(key, day);
    }
  }
  const reconciliations = reconciliationDates(runs ?? [], today);
  const cutoff = daysBefore(today, staleAfterDays);

  return accounts.map((account) => {
    const owner = account.owner ?? '';
    const key = accountKey(owner, account.account_type);
    const holdingsUpdated = isoDay(account.last_updated);
    const latestTransaction = transactionDates.get(key) ?? null;
    const reconciliation = reconciliations.get(key);
    const transactionsLoaded = transactions.has(owner.toLowerCase());
    const reconciliationsLoaded = runs !== null;
    const hasHoldings = hasOpenHoldings(account);
    // A future date (a wrong clock) is ignored, as for reconciliations.
    const checkedDay = isoDay(account.balance_checked);
    const balanceChecked =
      checkedDay && checkedDay <= today ? checkedDay : null;
    const confirmed = laterOf(
      laterOf(holdingsUpdated, latestTransaction),
      laterOf(reconciliation?.latestClean ?? null, balanceChecked)
    );
    return {
      key,
      owner,
      account,
      holdingsUpdated,
      latestTransaction,
      transactionsLoaded,
      lastReconciliation: reconciliation?.latest ?? null,
      balanceChecked,
      lastChecked: laterOf(reconciliation?.latest ?? null, balanceChecked),
      reconciliationsLoaded,
      hasHoldings,
      stale:
        hasHoldings &&
        transactionsLoaded &&
        reconciliationsLoaded &&
        (confirmed === null || confirmed < cutoff),
      neverReconciled:
        hasHoldings &&
        reconciliationsLoaded &&
        !reconciliation &&
        !balanceChecked,
    };
  });
}

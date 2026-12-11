import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';

import { getBotRuns, getTransactions, type BotRun } from '../api';
import { useConfig } from '../ConfigContext';
import { RECONCILE_PARAM } from '../hooks/useRequestedReconcile';
import { localDateISO } from '../lib/date';
import {
  buildAccountFreshness,
  DEFAULT_STALE_AFTER_DAYS,
  RECONCILIATION_BOT_ID,
  type AccountFreshness,
} from '../lib/dataFreshness';
import { accountPagePath, isModeEnabled } from '../routes/registry';
import tableStyles from '../styles/table.module.css';
import type { Account, Transaction } from '../types';
import { accountLabel } from '../utils/accountTypes';

// The run store keeps this many runs per bot (backend/bots/runs.py MAX_RUNS).
const RUN_HISTORY = 50;
const DISMISSED_KEY = 'dataFreshnessDismissed';
const MUTED = { color: 'var(--surface-muted-color)' };
const CELL = tableStyles.cell;
const COLUMNS = [
  'account',
  'holdings',
  'transaction',
  'reconciled',
  'status',
] as const;

type Sources = {
  transactions: Map<string, Transaction[]>;
  runs: BotRun[] | null;
};

/** The settled list, or null (logged) when the request failed or sent something else. */
function listOrNull<T>(
  result: PromiseSettledResult<unknown>,
  what: string
): T[] | null {
  if (result.status === 'fulfilled' && Array.isArray(result.value)) {
    return result.value as T[];
  }
  const problem = result.status === 'rejected' ? result.reason : result.value;
  console.warn(`Data freshness: ${what} unavailable`, problem);
  return null;
}

async function loadSources(owners: string[]): Promise<Sources> {
  const [runs, ...ledgers] = await Promise.allSettled([
    (async () => getBotRuns(RECONCILIATION_BOT_ID, RUN_HISTORY))(),
    ...owners.map(async (owner) => getTransactions({ owner })),
  ]);
  const transactions = new Map<string, Transaction[]>();
  ledgers.forEach((result, index) => {
    const rows = listOrNull<Transaction>(result, 'transactions');
    if (rows) transactions.set(owners[index].toLowerCase(), rows);
  });
  return { transactions, runs: listOrNull<BotRun>(runs, 'reconciliations') };
}

/**
 * Transactions and reconciliation runs. Keyed on the accounts array itself, which
 * only a new portfolio fetch replaces, so an import or edit reloads the dates.
 */
function useFreshnessSources(accounts: Account[]): Sources | null {
  const [sources, setSources] = useState<Sources | null>(null);
  useEffect(() => {
    // Nothing to list (a group with no accounts), so nothing to request.
    if (accounts.length === 0) return;
    let cancelled = false;
    const owners = Array.from(
      new Set(accounts.map((account) => account.owner ?? '').filter(Boolean))
    );
    void loadSources(owners).then((loaded) => {
      if (!cancelled) setSources(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [accounts]);
  return sources;
}

const readDismissed = (): string[] => {
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(DISMISSED_KEY) ?? '[]'
    );
    return Array.isArray(stored)
      ? stored.filter((k) => typeof k === 'string')
      : [];
  } catch (err) {
    // Storage blocked or hand-edited: nothing is dismissed.
    console.warn('Data freshness: could not read dismissed accounts', err);
    return [];
  }
};

/** Accounts the user has said not to flag, remembered per browser. */
function useDismissed(): [Set<string>, (key: string) => void] {
  const [keys, setKeys] = useState(readDismissed);
  const toggle = useCallback((key: string) => {
    setKeys((current) => {
      const next = current.includes(key)
        ? current.filter((k) => k !== key)
        : [...current, key];
      try {
        window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
      } catch (err) {
        // The choice still applies for this page view.
        console.warn('Data freshness: could not save dismissed accounts', err);
      }
      return next;
    });
  }, []);
  return [new Set(keys), toggle];
}

/** The pages where an account's data is updated and reconciled. */
function useAccountLinks() {
  const location = useLocation();
  const { tabs, disabledTabs } = useConfig();
  const accountsPageEnabled = isModeEnabled('accounts', tabs, disabledTabs);
  return (row: AccountFreshness) => {
    const onDashboard = (extra: Record<string, string>) => {
      const params = new URLSearchParams(location.search);
      params.delete('account');
      Object.entries({ owner: row.owner, ...extra }).forEach(([key, value]) =>
        params.set(key, value)
      );
      return { pathname: location.pathname, search: `?${params.toString()}` };
    };
    return {
      update: accountsPageEnabled
        ? accountPagePath(row.owner, row.account.account_type)
        : onDashboard({}),
      reconcile: onDashboard({ [RECONCILE_PARAM]: row.account.account_type }),
    };
  };
}

type RowProps = {
  row: AccountFreshness;
  name: string;
  dismissed: boolean;
  onToggle: () => void;
  links: ReturnType<ReturnType<typeof useAccountLinks>>;
};

function StatusCell({ row, name, dismissed, onToggle, links }: RowProps) {
  const { t } = useTranslation();
  const flagged = row.stale || row.neverReconciled;
  const aria = { account: name };
  const action = 'ml-2 text-xs underline';
  if (!row.hasHoldings) {
    return <span style={MUTED}>{t('dataFreshness.noHoldings')}</span>;
  }
  if (!flagged) {
    const known = row.transactionsLoaded && row.reconciliationsLoaded;
    return (
      <span style={MUTED}>{known ? t('dataFreshness.current') : '—'}</span>
    );
  }
  if (dismissed) {
    return (
      <>
        <span style={MUTED}>{t('dataFreshness.dismissed')}</span>
        <button
          type="button"
          className={action}
          onClick={onToggle}
          aria-label={t('dataFreshness.restoreAria', aria)}
        >
          {t('dataFreshness.restore')}
        </button>
      </>
    );
  }
  return (
    <>
      {row.stale && (
        <strong className="mr-2 text-amber-500">
          {t('dataFreshness.stale')}
        </strong>
      )}
      {row.neverReconciled && (
        <span className="text-amber-500">
          {t('dataFreshness.neverReconciled')}
        </span>
      )}
      {row.stale && (
        <Link
          to={links.update}
          className={action}
          aria-label={t('dataFreshness.updateAria', aria)}
        >
          {t('dataFreshness.update')}
        </Link>
      )}
      <Link
        to={links.reconcile}
        className={action}
        aria-label={t('dataFreshness.reconcileAria', aria)}
      >
        {t('dataFreshness.reconcile')}
      </Link>
      <button
        type="button"
        className={action}
        onClick={onToggle}
        aria-label={t('dataFreshness.dismissAria', aria)}
      >
        {t('dataFreshness.dismiss')}
      </button>
    </>
  );
}

function FreshnessRow(props: RowProps) {
  const { row, name, links } = props;
  return (
    <tr data-testid={`freshness-${row.key}`}>
      <td className={CELL}>
        <Link to={links.update}>{name}</Link>
      </td>
      <td className={CELL}>{row.holdingsUpdated ?? '—'}</td>
      <td className={CELL}>{row.latestTransaction ?? '—'}</td>
      <td className={CELL}>{row.lastReconciliation ?? '—'}</td>
      <td className={CELL}>
        <StatusCell {...props} />
      </td>
    </tr>
  );
}

function FreshnessTable({
  rows,
  ownerName,
}: {
  rows: AccountFreshness[];
  ownerName: (owner: string) => string;
}) {
  const { t } = useTranslation();
  const [dismissed, toggle] = useDismissed();
  const linksFor = useAccountLinks();
  const flagged = rows.filter(
    (row) => (row.stale || row.neverReconciled) && !dismissed.has(row.key)
  );
  const incomplete = rows.some(
    (row) => !row.transactionsLoaded || !row.reconciliationsLoaded
  );
  return (
    <>
      <p className="mb-2 text-sm" data-testid="freshness-summary">
        {flagged.length > 0
          ? t('dataFreshness.flaggedCount', { count: flagged.length })
          : t('dataFreshness.noneFlagged')}
      </p>
      {incomplete && (
        <p role="status" className="mb-2 text-sm text-amber-500">
          {t('dataFreshness.loadFailed')}
        </p>
      )}
      <div className={tableStyles.scrollContainer}>
        <table className={tableStyles.table}>
          <thead>
            <tr>
              {COLUMNS.map((column) => (
                <th key={column} className={CELL}>
                  {t(`dataFreshness.columns.${column}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <FreshnessRow
                key={`${row.key}-${index}`}
                row={row}
                name={`${ownerName(row.owner)} · ${accountLabel(row.account)}`}
                dismissed={dismissed.has(row.key)}
                onToggle={() => toggle(row.key)}
                links={linksFor(row)}
              />
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

type Props = {
  /** Every account in the portfolio; the owner and type filters narrow the list. */
  accounts: Account[];
  owner?: string | null;
  accountType?: string | null;
  ownerName: (owner: string) => string;
};

/**
 * The Dashboard's "Data as of" list (#12075). Read-only, and it loads its own
 * dates after the page has rendered.
 */
export default function DataFreshness({
  accounts,
  owner,
  accountType,
  ownerName,
}: Props) {
  const { t } = useTranslation();
  const headingId = useId();
  const { dataStaleAfterDays = DEFAULT_STALE_AFTER_DAYS } = useConfig();
  const sources = useFreshnessSources(accounts);
  const inScope = accounts.filter(
    (account) =>
      (!owner || account.owner === owner) &&
      (!accountType || account.account_type === accountType)
  );
  if (inScope.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      className="mb-4 rounded-lg border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] p-3"
    >
      <h2 id={headingId} className="mt-0 text-lg">
        {t('dataFreshness.title')}
      </h2>
      <p className="mb-1 text-xs" style={MUTED}>
        {t('dataFreshness.rule', { count: dataStaleAfterDays })}
      </p>
      {sources === null ? (
        <p className="text-sm" style={MUTED}>
          {t('common.loading')}
        </p>
      ) : (
        <FreshnessTable
          ownerName={ownerName}
          rows={buildAccountFreshness({
            accounts: inScope,
            transactions: sources.transactions,
            runs: sources.runs,
            staleAfterDays: dataStaleAfterDays,
            today: localDateISO(),
          })}
        />
      )}
    </section>
  );
}

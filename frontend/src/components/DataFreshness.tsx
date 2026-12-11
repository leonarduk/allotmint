import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';

import { useConfig } from '../ConfigContext';
import { useAccountLinks } from '../hooks/useAccountLinks';
import { useDismissedAccounts } from '../hooks/useDismissedAccounts';
import { localDateISO } from '../lib/date';
import {
  buildAccountFreshness,
  DEFAULT_STALE_AFTER_DAYS,
  type AccountFreshness,
} from '../lib/dataFreshness';
import {
  loadFreshnessSources,
  type FreshnessSources,
} from '../lib/freshnessSources';
import tableStyles from '../styles/table.module.css';
import type { Account } from '../types';
import { accountLabel } from '../utils/accountTypes';

const MUTED = { color: 'var(--surface-muted-color)' };
const CELL = tableStyles.cell;
const COLUMNS = [
  'account',
  'holdings',
  'transaction',
  'reconciled',
  'status',
] as const;

/**
 * Transactions and reconciliation runs. Keyed on the accounts array itself, which
 * only a new portfolio fetch replaces, so an import or edit reloads the dates.
 */
function useFreshnessSources(accounts: Account[]): FreshnessSources | null {
  const [sources, setSources] = useState<FreshnessSources | null>(null);
  useEffect(() => {
    // Nothing to list (a group with no accounts), so nothing to request.
    if (accounts.length === 0) return;
    let cancelled = false;
    const owners = Array.from(
      new Set(accounts.map((account) => account.owner ?? '').filter(Boolean))
    );
    void loadFreshnessSources(owners).then((loaded) => {
      if (!cancelled) setSources(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [accounts]);
  return sources;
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
  const [dismissed, toggle] = useDismissedAccounts();
  const linksFor = useAccountLinks(useLocation());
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
                links={linksFor(row.owner, row.account.account_type)}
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

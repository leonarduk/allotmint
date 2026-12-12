import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';

import { useConfig } from '../ConfigContext';
import { useAccountLinks } from '../hooks/useAccountLinks';
import { useBalanceChecks, withBalanceChecks } from '../hooks/useBalanceChecks';
import { localDateISO } from '../lib/date';
import { money } from '../lib/money';
import {
  buildAccountFreshness,
  DATA_FRESHNESS_ID,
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
import { accountCurrency, isSterling, nativeCash } from './accountFormFields';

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
  onConfirm: () => Promise<void>;
  links: ReturnType<ReturnType<typeof useAccountLinks>>;
};

const ACTION = 'ml-2 text-xs underline';

/**
 * The recorded balance as the provider would show it: a non-sterling account's
 * cash in its own currency (#11662), with anything else it holds in pounds.
 */
function recordedBalance(account: Account): string {
  const currency = accountCurrency(account);
  const cashRows = (account.holdings ?? []).filter(
    (h) => h.ticker?.toUpperCase() === `CASH.${currency}`
  );
  // With no cash of its own to quote, the pounds value is the one figure.
  if (isSterling(currency) || cashRows.length === 0) {
    return money(account.value_estimate_gbp);
  }
  const cash = money(nativeCash(account), currency);
  const cashGbp = cashRows.reduce(
    (sum, h) => sum + (h.market_value_gbp ?? 0),
    0
  );
  const rest = account.value_estimate_gbp - cashGbp;
  // A negative remainder (cash above the account's value) would read as a
  // nonsense "+ -£x"; the pounds total is the one safe figure then.
  if (rest < -0.005) return money(account.value_estimate_gbp);
  return rest < 0.005 ? cash : `${cash} + ${money(rest)}`;
}

/**
 * "Balance checked today" (#12183): shows the recorded balance, and stores
 * today's date once the user says it matches the provider.
 */
function BalanceCheck({ row, name, onConfirm }: Omit<RowProps, 'links'>) {
  const { t } = useTranslation();
  const [state, setState] = useState<'idle' | 'asking' | 'saving' | 'failed'>(
    'idle'
  );
  if (state === 'idle') {
    return (
      <button
        type="button"
        className={ACTION}
        onClick={() => setState('asking')}
        aria-label={t('dataFreshness.balanceCheckAria', { account: name })}
      >
        {t('dataFreshness.balanceCheck')}
      </button>
    );
  }
  const save = async () => {
    setState('saving');
    try {
      await onConfirm();
    } catch (err) {
      console.warn('Data freshness: could not save the balance check', err);
      setState('failed');
    }
  };
  return (
    <span className="mt-1 block text-xs">
      {t('dataFreshness.balanceQuestion', {
        amount: recordedBalance(row.account),
      })}
      <button
        type="button"
        className={ACTION}
        onClick={() => void save()}
        disabled={state === 'saving'}
      >
        {t('dataFreshness.balanceMatches')}
      </button>
      <button type="button" className={ACTION} onClick={() => setState('idle')}>
        {t('common.cancel')}
      </button>
      {state === 'failed' && (
        <span role="alert" className="block text-amber-500">
          {t('dataFreshness.balanceFailed')}
        </span>
      )}
    </span>
  );
}

function StatusCell(props: RowProps) {
  const { row, name, links } = props;
  const { t } = useTranslation();
  const aria = { account: name };
  if (!row.hasHoldings) {
    return <span style={MUTED}>{t('dataFreshness.noHoldings')}</span>;
  }
  if (!row.stale && !row.neverReconciled) {
    const known = row.transactionsLoaded && row.reconciliationsLoaded;
    return (
      <span style={MUTED}>{known ? t('dataFreshness.current') : '—'}</span>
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
          className={ACTION}
          aria-label={t('dataFreshness.updateAria', aria)}
        >
          {t('dataFreshness.update')}
        </Link>
      )}
      <Link
        to={links.reconcile}
        className={ACTION}
        aria-label={t('dataFreshness.reconcileAria', aria)}
      >
        {t('dataFreshness.reconcile')}
      </Link>
      <BalanceCheck {...props} />
    </>
  );
}

/** The latest check, saying so when it was a balance check, not a statement. */
function LastChecked({ row }: { row: AccountFreshness }) {
  const { t } = useTranslation();
  if (row.balanceChecked && row.balanceChecked === row.lastChecked) {
    return t('dataFreshness.byBalance', { date: row.balanceChecked });
  }
  return row.lastChecked ?? '—';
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
      <td className={CELL}>
        <LastChecked row={row} />
      </td>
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
  const [, confirm] = useBalanceChecks();
  const linksFor = useAccountLinks(useLocation());
  const flagged = rows.filter((row) => row.stale || row.neverReconciled);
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
                onConfirm={() => confirm(row.owner, row.account.account_type)}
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
 * The Dashboard's "Data as of" list (#12075). It loads its own dates after the
 * page has rendered; the only thing it writes is a balance check (#12183).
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
  const [confirmed] = useBalanceChecks();
  const sectionRef = useRef<HTMLElement>(null);
  const loaded = sources !== null;
  // A link to this section arrives before the portfolio that draws it.
  useEffect(() => {
    if (loaded && window.location.hash === `#${DATA_FRESHNESS_ID}`) {
      sectionRef.current?.scrollIntoView?.();
    }
  }, [loaded]);
  const inScope = accounts.filter(
    (account) =>
      (!owner || account.owner === owner) &&
      (!accountType || account.account_type === accountType)
  );
  if (inScope.length === 0) return null;
  return (
    <section
      ref={sectionRef}
      id={DATA_FRESHNESS_ID}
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
            accounts: withBalanceChecks(inScope, confirmed),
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

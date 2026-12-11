import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, ChangeEventHandler, FormEvent } from 'react';
import type { OwnerSummary, Transaction } from '../types';
import {
  type ManualHoldingAccount,
  createManualHolding,
  createTransaction,
  deleteTransaction,
  getManualHoldings,
  getTransactions,
  updateTransaction,
} from '../api';
import { useFetch } from '../hooks/useFetch';
import { useReportingCurrency } from '../hooks/useReportingCurrency';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { createOwnerDisplayLookup, pickDefaultOwner } from '../utils/owners';
import { useAuth } from '../AuthContext';
import { useDemoReadOnly } from '../hooks/useDemoReadOnly';
import { useOwnerAccountParams } from '../hooks/useOwnerAccountParams';
import { TransactionEditorForm } from './transactions/TransactionEditorForm';
import { TransactionsFilters } from './transactions/TransactionsFilters';
import { findDisplayName, sharedAccountNames } from '../utils/accountTypes';
import {
  buildTransactionPayload,
  createTransactionFormValues,
  EMPTY_TRANSACTION_FORM_VALUES,
  type TransactionFormValues,
} from './transactions/transactionForm';
import {
  buildBulkDeletionOrder,
  filterAndSortTransactions,
  summariseTransactions,
  type TradeSideFilter,
} from './transactions/transactionTable';
import { TransactionsTable } from './transactions/TransactionsTable';
import { TradeJournalPrompt } from './TradeJournalPrompt';
import { useTransactionsTableState } from '../hooks/useTransactionsTableState';
import surface from '../styles/surface.module.css';
import { AccountLink } from './AccountLink';
import { withNode } from '../utils/accountSentences';

type Props = {
  owners: OwnerSummary[];
  inputOnly?: boolean;
};

export function TransactionsPage({ owners, inputOnly = false }: Props) {
  const { owner, account, setOwnerAccount } = useOwnerAccountParams();
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [side, setSide] = useState<TradeSideFilter>('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [formValues, setFormValues] = useState<TransactionFormValues>(
    EMPTY_TRANSACTION_FORM_VALUES
  );
  const [submitting, setSubmitting] = useState(false);
  const [manualSubmitting, setManualSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);
  // The trade just created, offered for the decision journal (#10488).
  const [savedTrades, setSavedTrades] = useState<Transaction[] | null>(null);
  const [manualError, setManualError] = useState<string | null>(null);
  const [manualSuccess, setManualSuccess] = useState<string | null>(null);
  const [manualAccounts, setManualAccounts] = useState<ManualHoldingAccount[]>(
    []
  );
  // Whose accounts `manualAccounts` holds: the owner field can already name
  // someone else while their accounts are still loading.
  const [manualAccountsOwner, setManualAccountsOwner] = useState('');
  // The dashboard's cost-basis checklist links here with the holding to
  // fill in (#7825); prefill the set-holding form from those params.
  const [searchParams] = useSearchParams();
  const costBasisTicker = (searchParams.get('ticker') ?? '').toUpperCase();
  const [manualOwner, setManualOwner] = useState(
    () => searchParams.get('owner') ?? ''
  );
  const [manualAccount, setManualAccount] = useState(
    () => searchParams.get('account') ?? ''
  );
  const [manualTicker, setManualTicker] = useState(costBasisTicker);
  const [manualValue, setManualValue] = useState('');
  const [manualUnits, setManualUnits] = useState(
    () => searchParams.get('units') ?? ''
  );
  const [manualPrice, setManualPrice] = useState('');
  // While filling in the checklist's holding, only units + price paid may be
  // saved: a Value-only save books today's price as a real ("book") cost,
  // which #7825 forbids (an estimate must never read as a recorded cost).
  const costBasisMode =
    costBasisTicker !== '' && manualTicker.trim() === costBasisTicker;
  const [editingId, setEditingId] = useState<string | null>(null);
  const { t } = useTranslation();
  const reporting = useReportingCurrency();
  const { user } = useAuth();
  const { demoReadOnly, reason } = useDemoReadOnly();
  const pageSizeOptions = [10, 20, 50, 100];
  const ownerLookup = useMemo(() => createOwnerDisplayLookup(owners), [owners]);

  const resetForm = useCallback(() => {
    setFormValues({ ...EMPTY_TRANSACTION_FORM_VALUES });
  }, []);

  const fetchTransactions = useCallback(
    () =>
      inputOnly
        ? Promise.resolve([])
        : getTransactions({
            owner: owner || undefined,
            account: account || undefined,
            start: start || undefined,
            end: end || undefined,
          }),
    [account, end, inputOnly, owner, start]
  );

  const {
    data: fetchedTransactions,
    loading,
    error,
    refetch,
  } = useFetch<Transaction[]>(fetchTransactions, [
    owner,
    account,
    start,
    end,
    refreshKey,
  ]);

  const transactions = useMemo(
    () =>
      fetchedTransactions
        ? filterAndSortTransactions(fetchedTransactions, side)
        : fetchedTransactions,
    [fetchedTransactions, side]
  );

  const {
    pageSize,
    setPageSize,
    resetToFirstPage,
    selectedIds,
    setSelectedIds,
    transactionById,
    paginatedTransactions,
    allPageIds,
    selectedCount,
    hasSelection,
    isAllPageSelected,
    isFirstPage,
    isLastPage,
    showingRangeLabel,
    currentPageDisplay,
    totalPagesDisplay,
    handleToggleSelect,
    handleToggleSelectAllOnPage,
    handlePreviousPage,
    handleNextPage,
  } = useTransactionsTableState(transactions ?? undefined);

  useEffect(() => {
    resetToFirstPage();
  }, [owner, account, start, end, side, pageSize, resetToFirstPage]);

  const summary = useMemo(
    () => summariseTransactions(transactions ?? []),
    [transactions]
  );
  // Fees ignore the Buy/Sell filter: it would hide account charges and make
  // the total disagree with the other pages (#11690).
  const feeSummary = useMemo(
    () => summariseTransactions(fetchedTransactions ?? []),
    [fetchedTransactions]
  );
  const feesScope = [owner || t('transactionsPage.allOwners'), account]
    .filter(Boolean)
    .join(' / ');
  const feesPeriod =
    start || end
      ? t('transactionsPage.feesRange', {
          from: start || '…',
          to: end || '…',
        })
      : t('transactionsPage.feesAllDates');

  const accountOptions = useMemo(() => {
    if (owner) {
      return owners.find((entry) => entry.owner === owner)?.accounts ?? [];
    }
    const options = new Set<string>();
    owners.forEach((entry) =>
      entry.accounts.forEach((value) => options.add(value))
    );
    return Array.from(options);
  }, [owner, owners]);

  // Without an owner selected the filter spans every owner, so name each id by
  // all their account display names instead of showing raw ids (#11693, #11984).
  const filterAccountNames = useMemo(() => {
    if (owner) {
      return owners.find((entry) => entry.owner === owner)?.account_labels;
    }
    return sharedAccountNames(owners, accountOptions);
  }, [accountOptions, owner, owners]);

  const accountName = useCallback(
    (ownerId: string, accountId: string) =>
      findDisplayName(owners.find((entry) => entry.owner === ownerId)?.account_labels, accountId),
    [owners]
  );
  const manualOwnerSummary = owners.find((entry) => entry.owner === manualOwner.trim());

  const handleOwnerChange = useCallback<ChangeEventHandler<HTMLSelectElement>>(
    (event) => setOwnerAccount(event.target.value, account),
    [account, setOwnerAccount]
  );

  const handleAccountChange = useCallback<
    ChangeEventHandler<HTMLSelectElement>
  >(
    (event) => setOwnerAccount(owner, event.target.value),
    [owner, setOwnerAccount]
  );

  const handleFormFieldChange = useCallback(
    <K extends keyof TransactionFormValues>(field: K) =>
      (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        const nextValue =
          field === 'ticker'
            ? event.target.value.toUpperCase()
            : event.target.value;
        setFormValues((current) => ({ ...current, [field]: nextValue }));
      },
    []
  );

  const handleEdit = useCallback(
    (transaction: Transaction) => {
      if (!transaction.id) {
        return;
      }
      setOwnerAccount(transaction.owner, transaction.account ?? '');
      setEditingId(transaction.id);
      setFormValues(createTransactionFormValues(transaction));
      setFormError(null);
      setFormSuccess(null);
    },
    [setOwnerAccount]
  );

  // Only the latest request may set the list: an earlier owner's can arrive last.
  const manualRequest = useRef(0);
  const fetchManualAccounts = useCallback(async (ownerValue: string) => {
    const request = ++manualRequest.current;
    const trimmedOwner = ownerValue.trim();
    if (!trimmedOwner) {
      setManualAccounts([]);
      return;
    }
    try {
      const response = await getManualHoldings(trimmedOwner);
      if (request !== manualRequest.current) return;
      setManualAccounts(response.accounts);
      setManualAccountsOwner(response.owner);
      setManualError(null);
    } catch (err) {
      if (request !== manualRequest.current) return;
      setManualError(
        err instanceof Error ? err.message : t('transactionsPage.loadManualFailed')
      );
    }
  }, [t]);

  useEffect(() => {
    if (owners.length === 0) {
      return;
    }
    const defaultOwner = pickDefaultOwner(owners, user);
    setManualOwner((current) => current || defaultOwner);
  }, [owners, user]);

  useEffect(() => {
    void fetchManualAccounts(manualOwner);
  }, [fetchManualAccounts, manualOwner]);

  const handleSaveManualHolding = useCallback(async () => {
    const trimmedOwner = manualOwner.trim();
    const trimmedAccount = manualAccount.trim();
    const ticker = manualTicker.trim().toUpperCase();

    setManualError(null);
    setManualSuccess(null);

    if (!trimmedOwner || !trimmedAccount || !ticker) {
      setManualError(t('transactionsPage.requiredFields'));
      return;
    }

    // In cost-basis mode the Value field is disabled and blanked, so any value
    // typed before returning to the checklist ticker is ignored here: it can
    // never be sent, and it cannot trap the save behind a hidden field.
    const effectiveValue = costBasisMode ? '' : manualValue;
    const hasValueInput = effectiveValue.trim() !== '';
    const hasUnitsInput = manualUnits.trim() !== '';
    const hasPriceInput = manualPrice.trim() !== '';
    const value = Number(effectiveValue);
    const units = Number(manualUnits);
    const price = Number(manualPrice);

    if (costBasisMode && (!hasUnitsInput || !hasPriceInput)) {
      setManualError(t('transactionsPage.costBasisNeedsPrice'));
      return;
    }
    if (hasValueInput && (!Number.isFinite(value) || value <= 0)) {
      setManualError(t('transactionsPage.valuePositive'));
      return;
    }
    if (hasUnitsInput !== hasPriceInput) {
      setManualError(t('transactionsPage.unitsAndPrice'));
      return;
    }
    if (hasUnitsInput && (!Number.isFinite(units) || units <= 0)) {
      setManualError(t('transactionsPage.unitsPositive'));
      return;
    }
    if (hasPriceInput && (!Number.isFinite(price) || price <= 0)) {
      setManualError(t('transactionsPage.pricePositive'));
      return;
    }

    const hasValue = hasValueInput;
    const hasUnitsPrice = hasUnitsInput && hasPriceInput;
    if (!hasValue && !hasUnitsPrice) {
      setManualError(t('transactionsPage.valueOrUnitsPrice'));
      return;
    }

    setManualSubmitting(true);
    try {
      await createManualHolding(
        hasValue
          ? {
              owner: trimmedOwner,
              account: trimmedAccount,
              ticker,
              value_gbp: value,
            }
          : {
              owner: trimmedOwner,
              account: trimmedAccount,
              ticker,
              units,
              price_gbp: price,
            }
      );
      setManualSuccess(t('transactionsPage.holdingSaved'));
      setManualTicker('');
      setManualValue('');
      setManualUnits('');
      setManualPrice('');
      await fetchManualAccounts(trimmedOwner);
    } catch (err) {
      setManualError(
        err instanceof Error ? err.message : t('transactionsPage.saveHoldingFailed')
      );
    } finally {
      setManualSubmitting(false);
    }
  }, [
    costBasisMode,
    fetchManualAccounts,
    manualAccount,
    manualOwner,
    manualPrice,
    manualTicker,
    manualUnits,
    manualValue,
    t,
  ]);

  const handleCancelEdit = useCallback(() => {
    setEditingId(null);
    resetForm();
    setFormError(null);
    setFormSuccess(null);
  }, [resetForm]);

  const handleDelete = useCallback(
    async (transaction: Transaction) => {
      if (!transaction.id) {
        return;
      }
      if (
        typeof window !== 'undefined' &&
        !window.confirm(t('transactionsPage.confirmDelete'))
      ) {
        return;
      }
      setFormError(null);
      setFormSuccess(null);
      try {
        await deleteTransaction(transaction.id);
        if (editingId === transaction.id) {
          setEditingId(null);
          resetForm();
        }
        setFormSuccess(t('transactionsPage.deleted'));
        setOwnerAccount(transaction.owner, transaction.account ?? '');
        setRefreshKey((key) => key + 1);
      } catch (err) {
        setFormError(
          err instanceof Error ? err.message : t('transactionsPage.deleteFailed')
        );
      }
    },
    [editingId, resetForm, setOwnerAccount, t]
  );

  const validatePayload = useCallback(() => {
    if (!owner || !account) {
      setFormError(t('transactionsPage.selectOwnerAccount'));
      return null;
    }
    const result = buildTransactionPayload(formValues, owner, account);
    if (result.error) {
      setFormError(result.error);
      return null;
    }
    return result.payload;
  }, [account, formValues, owner, t]);

  const handleBulkDelete = useCallback(async () => {
    if (!hasSelection) {
      return;
    }
    if (
      typeof window !== 'undefined' &&
      !window.confirm(
        t('transactionsPage.confirmBulkDelete', { count: selectedCount })
      )
    ) {
      return;
    }
    setFormError(null);
    setFormSuccess(null);
    try {
      for (const id of buildBulkDeletionOrder(selectedIds)) {
        await deleteTransaction(id);
      }
      if (editingId && selectedIds.includes(editingId)) {
        setEditingId(null);
        resetForm();
      }
      const firstSelected = selectedIds[0]
        ? transactionById.get(selectedIds[0])
        : null;
      if (firstSelected) {
        setOwnerAccount(
          firstSelected.owner,
          firstSelected.account ?? ''
        );
      }
      setSelectedIds([]);
      setFormSuccess(
        t('transactionsPage.bulkDeleted', { count: selectedCount })
      );
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : t('transactionsPage.bulkDeleteFailed')
      );
    }
  }, [
    editingId,
    hasSelection,
    resetForm,
    selectedCount,
    selectedIds,
    setOwnerAccount,
    setSelectedIds,
    t,
    transactionById,
  ]);

  const handleApplyToSelected = useCallback(async () => {
    if (!hasSelection) {
      return;
    }
    const payload = validatePayload();
    if (!payload) {
      return;
    }
    if (
      typeof window !== 'undefined' &&
      !window.confirm(
        t('transactionsPage.confirmBulkUpdate', { count: selectedCount })
      )
    ) {
      return;
    }
    setFormError(null);
    setFormSuccess(null);
    setSubmitting(true);
    try {
      await Promise.all(
        selectedIds.map((id) => updateTransaction(id, payload))
      );
      if (editingId && selectedIds.includes(editingId)) {
        setEditingId(null);
      }
      setOwnerAccount(payload.owner, payload.account);
      setSelectedIds([]);
      setFormSuccess(
        t('transactionsPage.bulkUpdated', { count: selectedCount })
      );
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : t('transactionsPage.bulkUpdateFailed')
      );
    } finally {
      setSubmitting(false);
    }
  }, [
    editingId,
    hasSelection,
    selectedCount,
    selectedIds,
    setOwnerAccount,
    setSelectedIds,
    t,
    validatePayload,
  ]);

  const handleSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setFormError(null);
      setFormSuccess(null);
      setSavedTrades(null);

      const payload = validatePayload();
      if (!payload) {
        return;
      }
      setSubmitting(true);
      try {
        if (editingId) {
          await updateTransaction(editingId, payload);
          setFormSuccess(t('transactionsPage.updated'));
          setEditingId(null);
        } else {
          const created = await createTransaction(payload);
          setFormSuccess(t('transactionsPage.created'));
          setSavedTrades([created]);
        }
        setOwnerAccount(payload.owner, payload.account);
        resetForm();
        setRefreshKey((key) => key + 1);
      } catch (err) {
        const defaultMessage = editingId
          ? t('transactionsPage.updateFailed')
          : t('transactionsPage.createFailed');
        setFormError(err instanceof Error ? err.message : defaultMessage);
      } finally {
        setSubmitting(false);
      }
    },
    [editingId, resetForm, setOwnerAccount, t, validatePayload]
  );

  const manualHoldingsSection = (
    <section className={`mb-6 ${surface.surfaceCard}`}>
      <h2 className={`mb-2 text-lg font-semibold ${surface.surfaceCardTitle}`}>
        {t('transactionsPage.inputTitle')}
      </h2>
      <p className={`mb-3 text-sm ${surface.surfaceMuted}`}>
        <Trans
          i18nKey="transactionsPage.inputIntro"
          components={{ txlink: <Link to="/transactions" /> }}
        />
      </p>
      {costBasisMode && (
        <p
          role="note"
          data-testid="cost-basis-hint"
          className="mb-3 rounded border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900"
        >
          {t('transactionsPage.costBasisHint', { ticker: costBasisTicker })}
        </p>
      )}
      {/* Field labels deliberately set no colour: they inherit the theme text
          colour from surface.surfaceCard (#8168). Do not add a light-only
          background here without also theming these labels. */}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <label className="text-sm">
          {t('transactionsPage.owner')}
          <input
            list="manual-owner-options"
            className="mt-1 w-full rounded border border-[var(--surface-card-border)] p-2"
            value={manualOwner}
            onChange={(event) => setManualOwner(event.target.value)}
            // eslint-disable-next-line i18next/no-literal-string -- owner id example, not prose
            placeholder="alice"
          />
          <datalist id="manual-owner-options">
            {owners.map((entry) => (
              <option key={entry.owner} value={entry.owner} />
            ))}
          </datalist>
        </label>
        <label className="text-sm">
          {t('transactionsPage.account')}
          <input
            className="mt-1 w-full rounded border border-[var(--surface-card-border)] p-2"
            value={manualAccount}
            onChange={(event) => setManualAccount(event.target.value)}
            list="manual-account-options"
            placeholder="ISA"
          />
          <datalist id="manual-account-options">
            {manualOwnerSummary?.accounts.map((id) => (
              <option key={id} value={id}>
                {findDisplayName(manualOwnerSummary.account_labels, id)}
              </option>
            ))}
          </datalist>
        </label>
        <label className="text-sm">
          {t('transactionsPage.ticker')}
          <input
            className="mt-1 w-full rounded border border-[var(--surface-card-border)] p-2 uppercase"
            value={manualTicker}
            onChange={(event) =>
              setManualTicker(event.target.value.toUpperCase())
            }
            // eslint-disable-next-line i18next/no-literal-string -- ticker example, not prose
            placeholder="VUSA.L"
          />
        </label>
        <label className="text-sm">
          {t('transactionsPage.valueGbp')}
          <input
            className="mt-1 w-full rounded border border-[var(--surface-card-border)] p-2 disabled:opacity-60"
            value={costBasisMode ? '' : manualValue}
            disabled={costBasisMode}
            onChange={(event) => setManualValue(event.target.value)}
            placeholder="1250"
          />
        </label>
        <label className="text-sm">
          {t('transactionsPage.units')}
          <input
            className="mt-1 w-full rounded border border-[var(--surface-card-border)] p-2"
            value={manualUnits}
            onChange={(event) => setManualUnits(event.target.value)}
            placeholder="10"
          />
        </label>
        <label className="text-sm">
          {t('transactionsPage.priceGbp')}
          <input
            className="mt-1 w-full rounded border border-[var(--surface-card-border)] p-2"
            value={manualPrice}
            onChange={(event) => setManualPrice(event.target.value)}
            placeholder="120.50"
          />
        </label>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="rounded bg-slate-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-60"
          disabled={manualSubmitting || demoReadOnly}
          title={reason()}
          onClick={() => void handleSaveManualHolding()}
        >
          {manualSubmitting
            ? t('transactionsPage.saving')
            : t('transactionsPage.saveHolding')}
        </button>
        {manualError && <p className="text-sm text-red-700">{manualError}</p>}
        {manualSuccess && (
          <p className="text-sm text-emerald-700">{manualSuccess}</p>
        )}
      </div>
      <div className="mt-4 space-y-2">
        <h3 className="text-sm font-semibold">{t('transactionsPage.savedAccounts')}</h3>
        {manualAccounts.length === 0 ? (
          <p className={`text-sm ${surface.surfaceMuted}`}>
            {t('transactionsPage.noSavedAccounts')}
          </p>
        ) : (
          <ul className="space-y-2">
            {manualAccounts.map((entry) => (
              <li
                key={entry.account_type}
                className="rounded border border-[var(--surface-card-border)] p-2 text-sm"
              >
                <div className="font-medium">
                  {withNode(
                    (account) =>
                      t('transactionsPage.accountSummary', {
                        account,
                        holdingCount: entry.holding_count,
                      }),
                    <AccountLink
                      owner={manualAccountsOwner}
                      account={entry.account_type}
                    >
                      {entry.display_name ?? entry.account_type.toUpperCase()}
                    </AccountLink>
                  )}
                </div>
                <div className={surface.surfaceMuted}>{entry.currency}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );

  return (
    <div>
      {inputOnly && manualHoldingsSection}
      {!inputOnly && (
        <>
          <h1>{t('transactionsPage.title')}</h1>
          <p className={`mb-3 text-sm ${surface.surfaceMuted}`}>
            <Link to="/input">{t('transactionsPage.inputLink')}</Link>
          </p>
          <TransactionsFilters
            owner={owner}
            account={account}
            start={start}
            end={end}
            owners={owners}
            ownerLookup={ownerLookup}
            accountOptions={accountOptions}
            accountNames={filterAccountNames}
            ownerLabel={t('owner.label')}
            startLabel={t('query.start')}
            endLabel={t('query.end')}
            onOwnerChange={handleOwnerChange}
            onAccountChange={handleAccountChange}
            onStartChange={(event) => setStart(event.target.value)}
            onEndChange={(event) => setEnd(event.target.value)}
            side={side}
            onSideChange={(event) =>
              setSide(event.target.value as TradeSideFilter)
            }
            ownerAccountLocked={Boolean(editingId)}
          />

          <TransactionEditorForm
            values={formValues}
            activeOwner={owner}
            activeAccount={accountName(owner, account) ?? account}
            editingId={editingId}
            hasSelection={hasSelection}
            selectedCount={selectedCount}
            submitting={submitting}
            onSubmit={handleSubmit}
            onFieldChange={handleFormFieldChange}
            onCancelEdit={handleCancelEdit}
            onApplyToSelected={handleApplyToSelected}
          />

          {editingId && (
            <p style={{ color: '#ffd24d' }}>
              {t('transactionsPage.editingNotice')}
            </p>
          )}

          {formError && <p style={{ color: 'red' }}>{formError}</p>}
          {formSuccess && <p style={{ color: 'limegreen' }}>{formSuccess}</p>}
          {savedTrades?.[0]?.owner && (
            <TradeJournalPrompt
              owner={savedTrades[0].owner}
              trades={savedTrades}
              onClose={() => setSavedTrades(null)}
            />
          )}
          {error && (
            <div>
              <p style={{ color: 'red' }}>{error.message}</p>
              <button type="button" onClick={refetch}>
                {t('common.retry')}
              </button>
            </div>
          )}

          {!loading && (transactions?.length ?? 0) > 0 && (
            <p data-testid="transactions-summary">
              {t('transactionsPage.realisedGainLoss')}{' '}
              <strong
                className={
                  summary.realisedGain > 0
                    ? 'text-positive'
                    : summary.realisedGain < 0
                      ? 'text-negative'
                      : 'text-gray'
                }
              >
                {reporting.format(summary.realisedGain)}
              </strong>
              {summary.sellsWithUnknownGain > 0 &&
                ` ${t('transactionsPage.excludesUnknownSales', {
                  count: summary.sellsWithUnknownGain,
                })}`}
              {' · '}
              <span title={t('transactionsPage.incomeHint')}>
                {t('transactionsPage.income')} {reporting.format(summary.income)}
              </span>{' '}
              <span data-testid="transactions-income-scope">
                ({t('transactionsPage.incomeScope')}
                {summary.estimatesLeftOut > 0 &&
                  `; ${t('transactionsPage.incomeExcludesEstimates', {
                    count: summary.estimatesLeftOut,
                  })}`}
                )
              </span>
              {' · '}
              {t('transactionsPage.fees')}{' '}
              <span data-testid="transactions-fees">
                {reporting.format(feeSummary.fees)}
              </span>{' '}
              <span data-testid="transactions-fees-scope">
                ({feesScope}, {feesPeriod}
                {feeSummary.tradesWithoutFees > 0 &&
                  `; ${t('transactionsPage.feesExcludesUnknown', {
                    count: feeSummary.tradesWithoutFees,
                  })}`}
                )
              </span>
            </p>
          )}
          {!loading && (transactions?.length ?? 0) > 0 && (
            // The figure is an approximation, not a tax computation (#7921).
            <p
              role="note"
              data-testid="realised-gain-caveat"
              className={`text-sm ${surface.surfaceMuted}`}
            >
              {t('transactionsPage.realisedGainCaveat')}
            </p>
          )}

          {loading ? (
            <p>{t('common.loading')}</p>
          ) : (
            <TransactionsTable
              accountName={accountName}
              transactions={paginatedTransactions}
              format={reporting.format}
              ownerLookup={ownerLookup}
              pageSize={pageSize}
              pageSizeOptions={pageSizeOptions}
              showingRangeLabel={showingRangeLabel}
              currentPageDisplay={currentPageDisplay}
              totalPagesDisplay={totalPagesDisplay}
              isFirstPage={isFirstPage}
              isLastPage={isLastPage}
              hasSelection={hasSelection}
              selectedCount={selectedCount}
              selectedIds={selectedIds}
              isAllPageSelected={isAllPageSelected}
              allPageIds={allPageIds}
              onPageSizeChange={setPageSize}
              onBulkDelete={handleBulkDelete}
              onPreviousPage={handlePreviousPage}
              onNextPage={handleNextPage}
              onToggleSelectAllOnPage={handleToggleSelectAllOnPage}
              onToggleSelect={handleToggleSelect}
              onEdit={handleEdit}
              onDelete={handleDelete}
            />
          )}
        </>
      )}
    </div>
  );
}

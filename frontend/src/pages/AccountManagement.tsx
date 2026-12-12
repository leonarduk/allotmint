import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { CashKind, CashTransactionType } from "../api";
import {
  closeAccount,
  createCashTransaction,
  createOwner,
  createTransaction,
  deleteAccount,
  deleteOwner,
  deleteTransaction,
  exportTransactionsCsv,
  getOwners,
  getPortfolio,
  getTransactions,
  reopenAccount,
  updateCashTransaction,
  updateTransaction,
} from "../api";
import { accountCurrency, isSterling, nativeCash } from "../components/accountFormFields";
import { CollapsibleSection } from "../components/CollapsibleSection";
import { AddAccountForm } from "../components/AddAccountForm";
import { CloseAccountForm } from "../components/CloseAccountForm";
import { EditAccountForm } from "../components/EditAccountForm";
import { computePortfolioTotals } from "../components/PortfolioSummary";
import { TransactionCsvImport } from "../components/TransactionCsvImport";
import { useRequestedTransaction } from "../hooks/useRequestedTransaction";
import { createTransactionFormValues, isTradeType, type TransactionFormValues } from "../components/transactions/transactionForm";
import { ProviderLink } from "../components/ProviderLink";
import { PropertyCard } from "../components/PropertyCard";
import { ProvidersCard } from "../components/ProvidersCard";
import { useAccountSelection, useOwnerSelection, type UnknownSelection } from "../hooks/useAccountSelection";
import { rememberOwner } from "../utils/owners";
import { useDemoReadOnly } from "../hooks/useDemoReadOnly";
import { useReportingCurrency } from "../hooks/useReportingCurrency";
import type { Account, Holding, OwnerSummary, Portfolio, Transaction } from "../types";
import { accountLabel, isAdultIsaAccount, pensionAccountKind } from "../utils/accountTypes";
import { money } from "../lib/money";
import { transactionUnits } from "../lib/transactionQuantity";
import { downloadCsvText } from "../utils/downloadCsvText";
import { newestFirst } from "../utils/transactionOrder";
import { Link, useSearchParams } from "react-router-dom";
import { accountPagePath } from "../routes/registry";

const CASH_TYPES: CashTransactionType[] = ["DEPOSIT", "WITHDRAWAL", "INTEREST", "FEES", "DIVIDEND"];
const ISA_DEPOSIT_KINDS: CashKind[] = ["isa_subscription", "isa_transfer_in"];
const PENSION_DEPOSIT_KINDS: CashKind[] = [
  "personal_contribution",
  "tax_relief",
  "employer_contribution",
  "transfer_in",
];
const FIELD = "w-full rounded border border-gray-700 bg-gray-800 p-2 text-white";
const BUTTON =
  "rounded btn-outline px-3 py-1 text-sm disabled:cursor-not-allowed disabled:opacity-50";
const CARD = "mb-6 rounded-lg border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] p-4";

const isCashIsa = (account: Account) => account.isa_kind === "cash";
/** The kinds a deposit into this account can be given; none for other accounts (#12197). */
const depositKinds = (account: Account): CashKind[] => {
  if (isAdultIsaAccount(account.account_type)) return ISA_DEPOSIT_KINDS;
  return pensionAccountKind(account.account_type) === "defined-contribution" ? PENSION_DEPOSIT_KINDS : [];
};
const isForeign = (account: Account) => !isSterling(accountCurrency(account));
// A ledger write rebuilds the account file with an upper-cased `account_type`,
// so account ids are compared ignoring case.
const sameAccount = (account: Account, id: string) => account.account_type.toLowerCase() === id.toLowerCase();
const isTradeRow = (row: Transaction) => row.type === "BUY" || row.type === "SELL";
/** A row that moves an instrument rather than cash, whatever its type says. */
const isInstrumentRow = (row: Transaction) =>
  isTradeRow(row) || (row.amount_minor == null && transactionUnits(row) != null);
// The API requires the trade fields to save a row with no type (a legacy entry).
const isUntypedRow = (row?: Transaction | null) => Boolean(row) && !row?.type;
const pounds = (minor?: number | null) => ((minor ?? 0) / 100).toFixed(2);
/** What a trade row is about: ticker, else the instrument name, else an explicit unknown (#11694). */
const instrumentLabel = (row: Transaction, unknown: string) =>
  row.ticker?.trim() || row.instrument_name?.trim() || unknown;
const todayIso = () => new Date().toISOString().slice(0, 10);
const statusOf = (error: unknown) => (error as { status?: number } | undefined)?.status ?? 0;
// An API error's message is the backend's `detail`, which says what to fix.
const errorText = (error: unknown) =>
  statusOf(error) && error instanceof Error && error.message ? error.message : `HTTP ${statusOf(error)}`;

type TransactionDraft = Pick<TransactionFormValues, "date" | "ticker" | "units" | "price" | "fees"> & {
  /** A cash type, BUY or SELL; "" for an untyped row being edited. */
  type: string;
  amount: string;
  note: string;
  /** A cash kind, or "" to leave it unset (the stored one is kept on edit). */
  kind: string;
};

/** Trade fields are shown for a buy or sell, and for any untyped row. */
const isTradeDraft = (draft: TransactionDraft, row?: Transaction | null) =>
  isTradeType(draft.type) || (isUntypedRow(row) && draft.type === "");
/** A saved non-trade row with no cash amount, such as a transfer in. */
const hasNoAmount = (row?: Transaction | null) =>
  Boolean(row) && !isUntypedRow(row) && !isTradeRow(row!) && row!.amount_minor == null;

function createDraft(row?: Transaction | null): TransactionDraft {
  // Reads `shares`, derives a missing price and finds a legacy reason.
  const values = createTransactionFormValues(row);
  return {
    type: row ? (row.type ?? "") : "DEPOSIT",
    date: values.date || todayIso(),
    amount: row?.amount_minor != null ? pounds(row.amount_minor) : "",
    ticker: values.ticker,
    units: values.units,
    price: values.price,
    fees: values.fees,
    note: values.reason,
    // A legacy kind outside the form's list (e.g. "account") is neither shown nor resent.
    kind: row?.kind && FORM_KINDS.has(row.kind) ? row.kind : "",
  };
}

const FORM_KINDS = new Set<string>([...ISA_DEPOSIT_KINDS, ...PENSION_DEPOSIT_KINDS]);

/** The kind to send: a chosen one, `null` to clear a stored kind, or nothing to leave it (#12197). */
function kindUpdate(draft: TransactionDraft, row?: Transaction | null): { kind?: CashKind | null } {
  if (draft.type !== "DEPOSIT") return {};
  if (draft.kind) return { kind: draft.kind as CashKind };
  return row?.kind && FORM_KINDS.has(row.kind) ? { kind: null } : {};
}

/**
 * Write one transaction: a cash movement (no instrument) or, on an account that
 * is not cash-only, a trade. `row` edits that row in place (#11615).
 */
async function saveTransaction(
  owner: string,
  account: string,
  draft: TransactionDraft,
  row?: Transaction | null,
): Promise<void> {
  const note = draft.note.trim();
  if (!note) throw new Error("reason");
  const fees = draft.fees.trim() ? Number(draft.fees) : undefined;
  if (fees !== undefined && !(fees >= 0)) throw new Error("fees");
  // The API drops the fees and comments of a row unless an edit resends them.
  const kept = {
    ...(fees === undefined ? {} : { fees }),
    ...(row?.comments ? { comments: row.comments } : {}),
  };
  const rowId = row?.id;
  if (isTradeDraft(draft, row)) {
    const trade = {
      owner,
      account,
      ticker: draft.ticker.trim().toUpperCase(),
      date: draft.date,
      price_gbp: Number(draft.price),
      units: Number(draft.units),
      reason: note,
      ...(isTradeType(draft.type) ? { type: draft.type } : {}),
      ...kept,
    };
    if (rowId) await updateTransaction(rowId, trade);
    else await createTransaction(trade);
    return;
  }
  const update = { owner, account, date: draft.date, reason: note, ...kept, ...kindUpdate(draft, row) };
  if (rowId && hasNoAmount(row)) {
    await updateCashTransaction(rowId, update);
    return;
  }
  const amountMinor = Math.round(Number(draft.amount) * 100);
  if (!Number.isFinite(amountMinor) || amountMinor <= 0) throw new Error("amount");
  if (rowId) {
    await updateCashTransaction(rowId, { ...update, amount_minor: amountMinor });
    return;
  }
  await createCashTransaction({
    owner,
    account,
    date: draft.date,
    type: draft.type as CashTransactionType,
    amount_minor: amountMinor,
    reason: note,
    ...(draft.type === "DEPOSIT" && draft.kind ? { kind: draft.kind as CashKind } : {}),
  });
}

/** The message key for each field the form checks before calling the API. */
const FORM_ERRORS: Record<string, string> = {
  amount: "accountManagement.amountRequired",
  reason: "accountManagement.reasonRequired",
  fees: "accountManagement.feesInvalid",
};

type TransactionFormProps = {
  owner: string;
  account: Account;
  row?: Transaction | null;
  onSaved: () => void;
  onCancel: () => void;
};

/** One transaction editor, for a new row or an existing one (#11615). */
function TransactionForm({ owner, account, row, onSaved, onCancel }: TransactionFormProps) {
  const { t } = useTranslation();
  const { demoReadOnly, reason: disabledReason } = useDemoReadOnly();
  const cashOnly = isCashIsa(account);
  const editingTrade = row ? isTradeRow(row) : false;
  const untyped = isUntypedRow(row);
  // A saved cash row keeps its type (the API takes no cash type on update), a
  // saved trade can only swap between buy and sell, and an untyped row can be
  // given either.
  const lockedType = row && !editingTrade && !untyped ? (row.type ?? "") : null;
  // A cash ISA earns interest; it holds nothing that could pay a dividend.
  const cashTypes = cashOnly ? CASH_TYPES.filter((type) => type !== "DIVIDEND") : CASH_TYPES;
  const kinds = depositKinds(account);
  const [draft, setDraft] = useState<TransactionDraft>(() => createDraft(row));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const trade = isTradeDraft(draft, row);
  const noAmount = hasNoAmount(row);
  const field = (id: string) => `${id}-${row?.id ?? "new"}`;
  const update = (patch: Partial<TransactionDraft>) => setDraft((current) => ({ ...current, ...patch }));

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await saveTransaction(owner, account.account_type, draft, row);
      onSaved();
    } catch (err) {
      const key = err instanceof Error ? FORM_ERRORS[err.message] : undefined;
      setError(t("accountManagement.failed", { error: key ? t(key) : errorText(err) }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-lg border border-[var(--surface-card-border)] bg-black/20 p-4"
    >
      {error && (
        <div role="alert" className="text-sm text-red-500">
          {error}
        </div>
      )}
      {cashOnly && <p className="text-sm text-[var(--surface-muted-color)]">{t("accountManagement.cashOnlyNotice")}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={field("tx-type")} className="mb-1 block text-sm text-[var(--surface-muted-color)]">
            {t("accountManagement.type")}
          </label>
          <select
            id={field("tx-type")}
            value={draft.type}
            onChange={(event) => update({ type: event.target.value })}
            disabled={lockedType !== null}
            className={FIELD}
          >
            {lockedType !== null && !(cashTypes as string[]).includes(lockedType) && (
              <option value={lockedType}>{lockedType}</option>
            )}
            {untyped && <option value="">{t("transactionEditor.untyped")}</option>}
            {!editingTrade &&
              !untyped &&
              cashTypes.map((type) => (
                <option key={type} value={type}>
                  {t(`accountManagement.cashTypes.${type}`)}
                </option>
              ))}
            {!cashOnly && lockedType === null && (
              <>
                <option value="BUY">BUY</option>
                <option value="SELL">SELL</option>
              </>
            )}
          </select>
        </div>
        <div>
          <label htmlFor={field("tx-date")} className="mb-1 block text-sm text-[var(--surface-muted-color)]">
            {t("accountManagement.date")}
          </label>
          <input
            id={field("tx-date")}
            type="date"
            // The form opens above the list, so focusing it brings it into view
            // when a row far down the page was edited.
            autoFocus
            value={draft.date}
            max={todayIso()}
            onChange={(event) => update({ date: event.target.value })}
            className={FIELD}
          />
        </div>
        {trade && <TradeFields draft={draft} field={field} onChange={update} />}
        {!trade && !noAmount && (
          <div>
            <label htmlFor={field("tx-amount")} className="mb-1 block text-sm text-[var(--surface-muted-color)]">
              {t("accountManagement.amount")}
            </label>
            <input
              id={field("tx-amount")}
              type="number"
              min="0"
              step="0.01"
              value={draft.amount}
              onChange={(event) => update({ amount: event.target.value })}
              className={FIELD}
            />
          </div>
        )}
        {(trade || noAmount) && (
          <div>
            <label htmlFor={field("tx-fees")} className="mb-1 block text-sm text-[var(--surface-muted-color)]">
              {t("accountManagement.fees")}
            </label>
            <input
              id={field("tx-fees")}
              type="number"
              min="0"
              step="0.01"
              value={draft.fees}
              onChange={(event) => update({ fees: event.target.value })}
              className={FIELD}
            />
          </div>
        )}
      </div>
      {kinds.length > 0 && draft.type === "DEPOSIT" && (
        <div>
          <label htmlFor={field("tx-kind")} className="mb-1 block text-sm text-[var(--surface-muted-color)]">
            {t("accountManagement.kind")}
          </label>
          <select
            id={field("tx-kind")}
            value={draft.kind}
            onChange={(event) => update({ kind: event.target.value })}
            className={FIELD}
          >
            <option value="">{t("accountManagement.kindUnset")}</option>
            {kinds.map((kind) => (
              <option key={kind} value={kind}>
                {t(`accountManagement.kinds.${kind}`)}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-[var(--surface-muted-color)]">{t("accountManagement.kindHint")}</p>
        </div>
      )}
      <div>
        <label htmlFor={field("tx-reason")} className="mb-1 block text-sm text-[var(--surface-muted-color)]">
          {t("accountManagement.reason")}
        </label>
        <input
          id={field("tx-reason")}
          type="text"
          value={draft.note}
          onChange={(event) => update({ note: event.target.value })}
          className={FIELD}
        />
      </div>
      <div className="flex gap-2">
        <button type="submit" disabled={busy || demoReadOnly} title={disabledReason()} className={BUTTON}>
          {busy ? t("accountManagement.saving") : t("accountManagement.save")}
        </button>
        <button type="button" onClick={onCancel} className={BUTTON}>
          {t("common.cancel")}
        </button>
      </div>
    </form>
  );
}

type TradeFieldsProps = {
  draft: TransactionDraft;
  field: (id: string) => string;
  onChange: (patch: Partial<TransactionDraft>) => void;
};

/** The instrument fields of a trade row; a cash ISA never offers them. */
function TradeFields({ draft, field, onChange }: TradeFieldsProps) {
  const { t } = useTranslation();
  return (
    <>
      <div>
        <label htmlFor={field("tx-ticker")} className="mb-1 block text-sm text-[var(--surface-muted-color)]">
          {t("accountManagement.ticker")}
        </label>
        <input
          id={field("tx-ticker")}
          type="text"
          value={draft.ticker}
          onChange={(event) => onChange({ ticker: event.target.value })}
          className={FIELD}
        />
      </div>
      <div>
        <label htmlFor={field("tx-units")} className="mb-1 block text-sm text-[var(--surface-muted-color)]">
          {t("accountManagement.units")}
        </label>
        <input
          id={field("tx-units")}
          type="number"
          min="0"
          step="any"
          value={draft.units}
          onChange={(event) => onChange({ units: event.target.value })}
          className={FIELD}
        />
      </div>
      <div>
        <label htmlFor={field("tx-price")} className="mb-1 block text-sm text-[var(--surface-muted-color)]">
          {t("accountManagement.price")}
        </label>
        <input
          id={field("tx-price")}
          type="number"
          min="0"
          step="0.0001"
          value={draft.price}
          onChange={(event) => onChange({ price: event.target.value })}
          className={FIELD}
        />
      </div>
    </>
  );
}
type NewOwnerFormProps = { onCreated: () => void; onCancel: () => void };

/** Add a household user: an owner id plus the name and email kept in person.json. */
function NewOwnerForm({ onCreated, onCancel }: NewOwnerFormProps) {
  const { t } = useTranslation();
  const { demoReadOnly, reason: disabledReason } = useDemoReadOnly();
  const [owner, setOwner] = useState("");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await createOwner({
        owner: owner.trim().toLowerCase(),
        ...(fullName.trim() ? { full_name: fullName.trim() } : {}),
        ...(email.trim() ? { email: email.trim() } : {}),
      });
      onCreated();
    } catch (err) {
      setError(t("accountManagement.failed", { error: errorText(err) }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="mt-3 space-y-3 rounded-lg border border-[var(--surface-card-border)] bg-black/20 p-4"
    >
      {error && (
        <div role="alert" className="text-sm text-red-500">
          {error}
        </div>
      )}
      <div>
        <label htmlFor="new-owner-id" className="mb-1 block text-sm text-[var(--surface-muted-color)]">
          {t("accountManagement.userId")}
        </label>
        <input
          id="new-owner-id"
          type="text"
          required
          pattern="[A-Za-z0-9_-]+"
          value={owner}
          onChange={(event) => setOwner(event.target.value)}
          placeholder={t("accountManagement.userIdHint")}
          className={FIELD}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="new-owner-name" className="mb-1 block text-sm text-[var(--surface-muted-color)]">
            {t("accountManagement.fullName")}
          </label>
          <input
            id="new-owner-name"
            type="text"
            value={fullName}
            onChange={(event) => setFullName(event.target.value)}
            className={FIELD}
          />
        </div>
        <div>
          <label htmlFor="new-owner-email" className="mb-1 block text-sm text-[var(--surface-muted-color)]">
            {t("accountManagement.email")}
          </label>
          <input
            id="new-owner-email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className={FIELD}
          />
        </div>
      </div>
      <div className="flex gap-2">
        <button type="submit" disabled={busy || demoReadOnly} title={disabledReason()} className={BUTTON}>
          {busy ? t("accountManagement.saving") : t("accountManagement.save")}
        </button>
        <button type="button" onClick={onCancel} className={BUTTON}>
          {t("common.cancel")}
        </button>
      </div>
    </form>
  );
}
type Panel = "new-user" | "add-account" | "edit-account" | "close-account" | "add-tx" | "import-tx" | null;

/** One owner's portfolio, never shown under another owner. */
function useOwnerPortfolio(owner: string, fail: (err: unknown) => void) {
  const [loaded, setLoaded] = useState<{ owner: string; portfolio: Portfolio | null; failed: boolean } | null>(null);
  // Only the latest request counts: a slow reply for the previous user must
  // not replace the one now on screen.
  const latest = useRef(0);

  const loadPortfolio = useCallback(
    async (target: string) => {
      const request = ++latest.current;
      try {
        const next = target ? await getPortfolio(target, { includeClosed: true }) : null;
        if (request === latest.current) setLoaded({ owner: target, portfolio: next, failed: false });
      } catch (err) {
        if (request !== latest.current) return;
        setLoaded((current) => ({
          owner: target,
          portfolio: current?.owner === target ? current.portfolio : null,
          failed: true,
        }));
        fail(err);
      }
    },
    [fail],
  );

  useEffect(() => {
    void loadPortfolio(owner);
  }, [owner, loadPortfolio]);

  const current = loaded?.owner === owner ? loaded : null;
  return { portfolio: current?.portfolio ?? null, loadFailed: current?.failed ?? false, loadPortfolio };
}

/** The selected account's ledger, never shown under another account. */
function useAccountTransactions(owner: string, accountName: string, fail: (err: unknown) => void) {
  const [loaded, setLoaded] = useState<{ key: string; rows: Transaction[] }>({ key: "", rows: [] });
  const latest = useRef(0);
  const keyOf = (target: string, account: string) => `${target}:${account}`.toLowerCase();

  const loadTransactions = useCallback(
    async (target: string, account: string) => {
      const request = ++latest.current;
      try {
        const rows = target && account ? await getTransactions({ owner: target, account }) : [];
        if (request === latest.current) setLoaded({ key: keyOf(target, account), rows });
      } catch (err) {
        if (request === latest.current) fail(err);
      }
    },
    [fail],
  );

  useEffect(() => {
    void loadTransactions(owner, accountName);
  }, [owner, accountName, loadTransactions]);

  return { rows: loaded.key === keyOf(owner, accountName) ? loaded.rows : [], loadTransactions };
}

/**
 * Owners → accounts → transactions for the page, loaded per selection. The
 * selection lives in the URL (`?owner=&account=`), so it can be linked to.
 */
function useAccountManagementData() {
  const { t } = useTranslation();
  const [owners, setOwners] = useState<OwnerSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  const fail = useCallback(
    (err: unknown) => setError(t("accountManagement.failed", { error: errorText(err) })),
    [t],
  );
  const reportUnknown = useCallback(
    ({ kind, value }: UnknownSelection) =>
      setError(t(`accountManagement.${kind === "owner" ? "unknownUser" : "unknownAccount"}`, { value })),
    [t],
  );

  const loadOwners = useCallback(async () => {
    try {
      setOwners(await getOwners());
    } catch (err) {
      fail(err);
    }
  }, [fail]);

  useEffect(() => {
    void loadOwners();
  }, [loadOwners]);

  const selection = useOwnerSelection(owners);
  const { owner, select } = selection;
  const { portfolio, loadFailed, loadPortfolio } = useOwnerPortfolio(owner, fail);
  const accountName = useAccountSelection(selection, portfolio?.accounts ?? null, reportUnknown);
  const { rows, loadTransactions } = useAccountTransactions(owner, accountName, fail);

  // Drop a removed user from the list at once, so the page does not fall back
  // to them while the list is read again.
  const forgetOwner = useCallback(
    (removed: string) => {
      setOwners((current) => current.filter((entry) => entry.owner !== removed));
      select("");
    },
    [select],
  );

  return {
    owners,
    owner,
    selectOwner: select,
    forgetOwner,
    portfolio,
    loadFailed,
    accountName,
    setAccountName: (next: string) => select(owner, next),
    rows,
    error,
    setError,
    fail,
    loadOwners,
    loadPortfolio,
    loadTransactions,
  };
}

/**
 * Run `close` when the selection moves off an account. The page's own pickers
 * close editors themselves; this covers a change that arrives through the URL.
 */
function useOnLeavingAccount(owner: string, accountName: string, close: () => void) {
  const previous = useRef({ owner, accountName });
  useEffect(() => {
    const was = previous.current;
    previous.current = { owner, accountName };
    const moved = was.owner !== owner || was.accountName.toLowerCase() !== accountName.toLowerCase();
    if (was.accountName && moved) close();
  }, [owner, accountName, close]);
}
type UsersCardProps = {
  owners: OwnerSummary[];
  owner: string;
  onSelect: (owner: string) => void;
  adding: boolean;
  onAdd: () => void;
  onRemove: () => void;
  children?: ReactNode;
};

/** Household users: pick the one whose accounts are being managed. */
function UsersCard({ owners, owner, onSelect, adding, onAdd, onRemove, children }: UsersCardProps) {
  const { t } = useTranslation();
  const { demoReadOnly, reason: disabledReason } = useDemoReadOnly();
  return (
    <section className={CARD}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold text-[var(--surface-card-color)]">{t("accountManagement.users")}</h2>
        <span className="ml-auto flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onAdd}
            disabled={adding || demoReadOnly}
            title={disabledReason()}
            className={BUTTON}
          >
            + {t("accountManagement.addUser")}
          </button>
          <button
            type="button"
            onClick={onRemove}
            disabled={!owner || demoReadOnly}
            title={disabledReason()}
            className={BUTTON}
          >
            {t("accountManagement.removeUser")}
          </button>
        </span>
      </div>
      <label htmlFor="account-owner" className="mb-1 block text-sm text-[var(--surface-muted-color)]">
        {t("accountManagement.selectUser")}
      </label>
      <select
        id="account-owner"
        value={owner}
        onChange={(event) => onSelect(event.target.value)}
        className={FIELD}
      >
        {owners.length === 0 && <option value="">{t("accountManagement.selectUser")}</option>}
        {owners.map((entry) => (
          <option key={entry.owner} value={entry.owner}>
            {entry.full_name?.trim() || entry.owner}
          </option>
        ))}
      </select>
      {children}
    </section>
  );
}

/**
 * A non-sterling account's cash in its own currency, with what it is worth in
 * the reporting currency. With no exchange rate it is not shown as worth
 * nothing: it says it is left out of totals (#11662).
 */
function ForeignCash({ account, converted }: { account: Account; converted: string }) {
  const { t } = useTranslation();
  const currency = accountCurrency(account);
  const amount = money(nativeCash(account), currency);
  const cash = (account.holdings ?? []).filter((holding) => holding.ticker?.toUpperCase() === `CASH.${currency}`);
  if (cash.some((holding) => holding.market_value_gbp == null)) {
    return <>{t("accountCurrency.cashUnconverted", { amount })}</>;
  }
  const approximate = cash.some((holding) => holding.fx_rate_source === "fallback");
  const key = approximate ? "accountCurrency.cashApproximate" : "accountCurrency.cashConverted";
  return <>{t(key, { amount, converted })}</>;
}

/**
 * What an account is worth, under its provider line (#11617): the cash it
 * holds, its stock value (a cash account holds none) and the rate it earns.
 */
function AccountTotals({ account }: { account: Account }) {
  const { t } = useTranslation();
  const reporting = useReportingCurrency();
  const totals = computePortfolioTotals([account]);
  const rate = account.interest_rate?.trim();
  // Pounds cash can only come from a ledger written before the account was
  // fenced (#11662), so it is shown as pounds, not as an empty foreign balance.
  const foreign = isForeign(account) && !(account.holdings ?? []).some((h) => h.ticker?.toUpperCase() === "CASH.GBP");
  const cash = reporting.format(totals.totalCash);
  return (
    <div className="mt-1 text-xs text-[var(--surface-muted-color)]">
      <span className="block">
        {foreign ? <ForeignCash account={account} converted={cash} /> : t("accountManagement.accountCash", { amount: cash })}
      </span>
      {!isCashIsa(account) && (!foreign || totals.totalStockValue !== 0) && (
        <span className="block">
          {t("accountManagement.accountStocks", { amount: reporting.format(totals.totalStockValue) })}
        </span>
      )}
      {rate && <span className="block">{t("accountManagement.accountInterest", { rate })}</span>}
    </div>
  );
}

type AccountsCardProps = {
  owner: string;
  accounts: Account[];
  /** The accounts could not be read, so an empty list says nothing about them. */
  loadFailed: boolean;
  selected: string;
  onSelect: (account: string) => void;
  onAdd: () => void;
  onEdit: () => void;
  onRemove: (account: Account) => void;
  onClose: () => void;
  onReopen: (account: Account) => void;
  adding: boolean;
  children?: ReactNode;
};

/** One owner's accounts: add, edit, close, remove and pick the one to work on. */
function AccountsCard({ owner, accounts, loadFailed, selected, onSelect, onAdd, onEdit, onRemove, onClose, onReopen, adding, children }: AccountsCardProps) {
  const { t } = useTranslation();
  const { demoReadOnly, reason: disabledReason } = useDemoReadOnly();
  const [showClosed, setShowClosed] = useState(false);
  const current = accounts.find((entry) => sameAccount(entry, selected)) ?? null;
  const hasClosed = accounts.some((entry) => entry.closed_date);
  // The selected account stays listed, so a link to a closed one still works.
  const visible = accounts.filter((entry) => showClosed || !entry.closed_date || sameAccount(entry, selected));
  return (
    <section className={CARD}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold text-[var(--surface-card-color)]">{t("accountManagement.accounts")}</h2>
        <span className="ml-auto flex flex-wrap gap-2">
          <button type="button" onClick={onAdd} disabled={adding || demoReadOnly} title={disabledReason()} className={BUTTON}>
            + {t("accountManagement.addAccount")}
          </button>
          <button
            type="button"
            onClick={onEdit}
            disabled={!current || demoReadOnly}
            title={disabledReason()}
            className={BUTTON}
          >
            {t("accountManagement.editAccount")}
          </button>
          <button
            type="button"
            onClick={() => (current?.closed_date ? onReopen(current) : onClose())}
            disabled={!current || demoReadOnly}
            title={disabledReason()}
            className={BUTTON}
          >
            {t(current?.closed_date ? "accountManagement.reopenAccount" : "accountManagement.closeAccount")}
          </button>
          <button
            type="button"
            onClick={() => current && onRemove(current)}
            disabled={!current || demoReadOnly}
            title={disabledReason()}
            className={BUTTON}
          >
            {t("accountManagement.removeAccount")}
          </button>
        </span>
      </div>
      {hasClosed && (
        <label className="mb-2 flex items-center gap-2 text-sm text-[var(--surface-muted-color)]">
          <input type="checkbox" checked={showClosed} onChange={(event) => setShowClosed(event.target.checked)} />
          {t("accountManagement.showClosed")}
        </label>
      )}
      {accounts.length === 0 ? (
        <p className="text-sm text-[var(--surface-muted-color)]">
          {t(loadFailed ? "accountManagement.accountsUnavailable" : "accountManagement.noAccounts")}
        </p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {visible.map((entry) => (
            <li key={entry.account_type}>
              {/* A link, so an account can be opened in a new tab; a plain
                  click selects it here (and closes any open editor). */}
              <Link
                to={accountPagePath(owner, entry.account_type)}
                aria-current={sameAccount(entry, selected) ? "true" : undefined}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  onSelect(entry.account_type);
                }}
                style={{ color: "inherit" }}
                className={`inline-block underline underline-offset-2 ${BUTTON} ${sameAccount(entry, selected) ? "bg-[var(--surface-muted-bg)]" : ""}`}
              >
                {accountLabel(entry)}
                {isCashIsa(entry) ? ` · ${t("addAccountForm.isaKinds.cash")}` : ""}
              </Link>
              {/* Beside the account link, not in it: links cannot nest. */}
              <ProviderLink providerId={entry.provider_id} className="mt-1 block text-xs" />
              {entry.closed_date && (
                <span className="mt-1 block text-xs text-[var(--surface-muted-color)]">
                  {t("accountManagement.closedOn", { date: entry.closed_date })}
                </span>
              )}
              <AccountTotals account={entry} />
            </li>
          ))}
        </ul>
      )}
      {children}
    </section>
  );
}
const isCashPosition = (holding: Holding) => (holding.ticker ?? "").toUpperCase().startsWith("CASH.");

/**
 * What a non-cash account holds, in a section that starts closed. A cash-only
 * account has no positions, so it gets no section at all.
 */
function PositionsCard({ account }: { account: Account | null }) {
  const { t } = useTranslation();
  const reporting = useReportingCurrency();
  if (!account || isCashIsa(account)) return null;
  const positions = (account.holdings ?? []).filter((holding) => !isCashPosition(holding));
  return (
    <CollapsibleSection
      className={CARD}
      defaultOpen={false}
      title={t("accountManagement.positions")}
      suffix={` · ${accountLabel(account)} (${positions.length})`}
    >
      {positions.length === 0 ? (
        <p className="text-sm text-[var(--surface-muted-color)]">{t("accountManagement.noPositions")}</p>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full text-left text-sm text-[var(--surface-muted-color)]">
            <thead className="text-[var(--surface-muted-color)]">
              <tr>
                <th scope="col" className="py-1">{t("accountManagement.ticker")}</th>
                <th scope="col" className="py-1">{t("accountManagement.units")}</th>
                <th scope="col" className="py-1 text-right">{t("accountManagement.value")}</th>
              </tr>
            </thead>
            <tbody>
              {positions.map((holding) => (
                <tr key={`${holding.ticker}-${holding.acquired_date ?? ""}`}>
                  <td className="py-1">
                    {holding.ticker}
                    {holding.name ? <span className="ml-2 text-[var(--surface-muted-color)]">{holding.name}</span> : null}
                  </td>
                  <td className="py-1">{holding.units}</td>
                  <td className="py-1 text-right">
                    {holding.market_value_gbp == null ? "—" : reporting.format(holding.market_value_gbp)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </CollapsibleSection>
  );
}

type TransactionsCardProps = {
  account: Account | null;
  rows: Transaction[];
  onAdd: () => void;
  onEdit: (row: Transaction) => void;
  onDelete: (row: Transaction) => void;
  onImport: () => void;
  onExport: () => void;
  adding: boolean;
  importing: boolean;
  /** The open editor or import panel, shown between the header and the list. */
  children?: ReactNode;
};

/** The selected account's ledger, with add/edit/delete for each row. */
function TransactionsCard(props: TransactionsCardProps) {
  const { account, rows, onAdd, onEdit, onDelete, onImport, onExport, adding, importing, children } = props;
  const { t } = useTranslation();
  const { demoReadOnly, reason: disabledReason } = useDemoReadOnly();
  // The ledger records pounds, so a non-sterling account takes no new rows (#11662).
  const noLedger = account !== null && isForeign(account);
  // Starts closed like Positions; the add and import forms render inside it, so they open it.
  const [open, setOpen] = useState(false);
  // An editor opened from a ?tx= link is not opened by this card's own buttons.
  useEffect(() => {
    if (adding) setOpen(true);
  }, [adding]);
  const openThen = (action: () => void) => () => {
    setOpen(true);
    action();
  };
  return (
    <CollapsibleSection
      className={CARD}
      open={open}
      onOpenChange={setOpen}
      title={t("accountManagement.transactions")}
      suffix={account ? ` · ${accountLabel(account)}` : ""}
      actions={
          <span className="ml-auto flex flex-wrap gap-2">
            <button type="button" onClick={onExport} disabled={!account} className={BUTTON}>
              {t("accountManagement.csv.export")}
            </button>
            <button
              type="button"
              onClick={openThen(onImport)}
              disabled={!account || noLedger || importing || demoReadOnly}
              title={disabledReason()}
              className={BUTTON}
            >
              {t("accountManagement.csv.import")}
            </button>
            <button
              type="button"
              onClick={openThen(onAdd)}
              disabled={!account || noLedger || adding || demoReadOnly}
              title={disabledReason()}
              className={BUTTON}
            >
              + {t("accountManagement.addTransaction")}
            </button>
          </span>
      }
    >
      {noLedger && <p className="mb-2 text-sm text-[var(--surface-muted-color)]">{t("accountCurrency.noTransactions")}</p>}
      {children}
      {rows.length === 0 ? (
        <p className="text-sm text-[var(--surface-muted-color)]">{t("accountManagement.noTransactions")}</p>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full text-left text-sm text-[var(--surface-muted-color)]">
            <thead className="text-[var(--surface-muted-color)]">
              <tr>
                <th scope="col" className="py-1">{t("accountManagement.date")}</th>
                <th scope="col" className="py-1">{t("accountManagement.type")}</th>
                <th scope="col" className="py-1">{t("accountManagement.amount")}</th>
                <th scope="col" className="py-1">{t("accountManagement.reason")}</th>
                <th scope="col" className="py-1">
                  <span className="sr-only">{t("accountManagement.editTransaction")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {newestFirst(rows).map((row) => (
                <tr key={row.id ?? `${row.date}-${row.type}-${row.amount_minor ?? row.ticker}`}>
                  <td className="py-1">{row.date}</td>
                  <td className="py-1">{row.type}</td>
                  <td className="py-1">
                    {isInstrumentRow(row)
                      ? `${transactionUnits(row) ?? "—"} × ${instrumentLabel(row, t("accountManagement.unknownInstrument"))} @ ${money(row.price_gbp)}`
                      : money((row.amount_minor ?? 0) / 100)}
                  </td>
                  <td className="py-1">{row.reason}</td>
                  <td className="py-1 text-right">
                    <button type="button" onClick={() => onEdit(row)} disabled={demoReadOnly} title={disabledReason()} className="mr-2 underline">
                      {t("accountManagement.editTransaction")}
                    </button>
                    <button type="button" onClick={() => onDelete(row)} disabled={demoReadOnly} title={disabledReason()} className="underline">
                      {t("accountManagement.removeTransaction")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </CollapsibleSection>
  );
}
/**
 * Open the ledger row named by `?tx=<id>` for editing, once, when its account's
 * rows have loaded (#12198). A read-only demo opens nothing: editing is off.
 */
function useOpenTransactionFromLink(
  rows: Transaction[],
  disabled: boolean,
  open: (row: Transaction) => void,
) {
  const [params] = useSearchParams();
  const txId = params.get("tx");
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!txId || disabled || opened.current === txId) return;
    const row = rows.find((candidate) => candidate.id === txId);
    if (!row) return;
    opened.current = txId;
    open(row);
  }, [txId, rows, disabled, open]);
}

/** Household users → accounts → transactions in one place (#11615). */
export function AccountManagement() {
  const { t } = useTranslation();
  const data = useAccountManagementData();
  const [panel, setPanel] = useState<Panel>(null);
  const [editingRow, setEditingRow] = useState<Transaction | null>(null);
  const accounts = data.portfolio?.accounts ?? [];
  const account = accounts.find((entry) => sameAccount(entry, data.accountName)) ?? null;

  const closeAccountEditors = useCallback(() => {
    setPanel((current) => (current === "new-user" ? current : null));
    setEditingRow(null);
  }, []);
  useOnLeavingAccount(data.owner, data.accountName, closeAccountEditors);
  const { demoReadOnly } = useDemoReadOnly();
  const openRowFromLink = useCallback((row: Transaction) => {
    setPanel(null);
    setEditingRow(row);
  }, []);
  useOpenTransactionFromLink(data.rows, demoReadOnly, openRowFromLink);
  // No form in the read-only demo, as with the disabled Add button.
  useRequestedTransaction(
    account && !isForeign(account) && !demoReadOnly ? account.account_type : undefined,
    useCallback(() => setPanel("add-tx"), []),
  );

  const reload = useCallback(() => {
    data.setError(null);
    void data.loadPortfolio(data.owner);
    void data.loadTransactions(data.owner, data.accountName);
  }, [data]);

  // The page banner reports the last action, so the next one starts without it:
  // left up, it reads as being about whatever is on screen now (#11642).
  const clearError = () => data.setError(null);

  function togglePanel(next: Panel) {
    clearError();
    setPanel(panel === next ? null : next);
  }

  // An open editor belongs to the selection it was opened on: saved against
  // another account, an edit would move the row there.
  function closeEditors() {
    clearError();
    setPanel(null);
    setEditingRow(null);
  }

  async function removeOwner() {
    if (!window.confirm(t("accountManagement.removeUserConfirm", { owner: data.owner }))) return;
    clearError();
    try {
      await deleteOwner(data.owner);
      data.forgetOwner(data.owner);
      await data.loadOwners();
    } catch (err) {
      data.fail(err);
    }
  }

  async function removeAccount(target: Account) {
    const values = { account: accountLabel(target) };
    if (!window.confirm(t("accountManagement.removeAccountConfirm", values))) return;
    clearError();
    try {
      await deleteAccount(data.owner, target.account_type);
    } catch (err) {
      if (statusOf(err) !== 409) {
        data.fail(err);
        return;
      }
      if (!window.confirm(t("accountManagement.removeAccountWithTransactions", values))) return;
      try {
        await deleteAccount(data.owner, target.account_type, true);
      } catch (retryErr) {
        data.fail(retryErr);
        return;
      }
    }
    reload();
  }

  async function reopen(target: Account) {
    clearError();
    try {
      await reopenAccount(data.owner, target.account_type);
      reload();
    } catch (err) {
      data.fail(err);
    }
  }

  async function removeRow(row: Transaction) {
    if (!row.id || !window.confirm(t("accountManagement.removeTransactionConfirm"))) return;
    clearError();
    try {
      await deleteTransaction(row.id);
      reload();
    } catch (err) {
      data.fail(err);
    }
  }

  async function exportRows(target: Account) {
    try {
      const csv = await exportTransactionsCsv(data.owner, target.account_type);
      downloadCsvText(csv, `${data.owner}-${target.account_type}-transactions.csv`);
    } catch (err) {
      data.setError(t("accountManagement.csv.exportFailed", { error: errorText(err) }));
    }
  }

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-6">
      <h1 className="mb-1 text-2xl font-semibold text-[var(--surface-card-color)]">{t("accountManagement.title")}</h1>
      <p className="mb-4 text-sm text-[var(--surface-muted-color)]">{t("accountManagement.subtitle")}</p>
      {data.error && (
        <div role="alert" className="mb-4 flex items-start gap-2 text-sm text-red-400">
          <span>{data.error}</span>
          <button type="button" onClick={() => data.setError(null)} aria-label={t("common.cancel")}>
            ×
          </button>
        </div>
      )}
      <UsersCard
        owners={data.owners}
        owner={data.owner}
        onSelect={(next) => {
          closeEditors();
          rememberOwner(data.owners, next);
          data.selectOwner(next);
        }}
        adding={panel === "new-user"}
        onAdd={() => togglePanel("new-user")}
        onRemove={() => void removeOwner()}
      >
        {panel === "new-user" && (
          <NewOwnerForm
            onCreated={() => {
              clearError();
              setPanel(null);
              void data.loadOwners();
            }}
            onCancel={() => setPanel(null)}
          />
        )}
      </UsersCard>
      <AccountsCard
        owner={data.owner}
        accounts={accounts}
        loadFailed={data.loadFailed}
        selected={data.accountName}
        onSelect={(next) => {
          closeEditors();
          data.setAccountName(next);
        }}
        adding={panel === "add-account"}
        onAdd={() => togglePanel("add-account")}
        onEdit={() => togglePanel("edit-account")}
        onRemove={(target) => void removeAccount(target)}
        onClose={() => togglePanel("close-account")}
        onReopen={(target) => void reopen(target)}
      >
        {panel === "add-account" && data.owner && (
          <div className="mt-3">
            <AddAccountForm
              owner={data.owner}
              onCreated={() => {
                setPanel(null);
                reload();
              }}
              onCancel={() => setPanel(null)}
            />
          </div>
        )}
        {panel === "close-account" && account && !account.closed_date && (
          <div className="mt-3">
            <CloseAccountForm
              key={account.account_type}
              name={accountLabel(account)}
              onConfirm={(closedDate) => closeAccount(data.owner, account.account_type, closedDate)}
              onClosed={() => {
                setPanel(null);
                reload();
              }}
              onCancel={() => setPanel(null)}
            />
          </div>
        )}
        {panel === "edit-account" && account && (
          <div className="mt-3">
            <EditAccountForm
              key={account.account_type}
              owner={data.owner}
              accounts={accounts.filter((entry) => !entry.closed_date || entry === account)}
              defaultAccount={account.account_type}
              onSaved={() => {
                setPanel(null);
                reload();
              }}
              onCancel={() => setPanel(null)}
            />
          </div>
        )}
      </AccountsCard>
      <ProvidersCard />
      <PropertyCard />
      <PositionsCard account={account} />
      <TransactionsCard
        account={account}
        rows={data.rows}
        adding={panel === "add-tx" || editingRow !== null}
        onAdd={() => {
          setEditingRow(null);
          togglePanel("add-tx");
        }}
        onEdit={(row) => {
          clearError();
          setPanel(null);
          setEditingRow(row);
        }}
        onDelete={(row) => void removeRow(row)}
        importing={panel === "import-tx"}
        onImport={() => {
          setEditingRow(null);
          setPanel("import-tx");
        }}
        onExport={() => account && void exportRows(account)}
      >
        {account && panel === "import-tx" && (
          <div className="mb-3">
            <TransactionCsvImport
              key={`${data.owner}:${data.accountName.toLowerCase()}`}
              owner={data.owner}
              account={data.accountName}
              onImported={reload}
              onClose={() => setPanel(null)}
            />
          </div>
        )}
        {account && (panel === "add-tx" || editingRow) && (
          <div className="mb-3">
            <TransactionForm
              key={editingRow?.id ?? "new"}
              owner={data.owner}
              account={account}
              row={editingRow}
              onSaved={() => {
                setPanel(null);
                setEditingRow(null);
                reload();
              }}
              onCancel={() => {
                setPanel(null);
                setEditingRow(null);
              }}
            />
          </div>
        )}
      </TransactionsCard>
    </div>
  );
}

export default AccountManagement;


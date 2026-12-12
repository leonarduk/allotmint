import type { MoneyFormatter } from "@/hooks/useReportingCurrency";
import { money } from "@/lib/money";
import { transactionUnits } from "@/lib/transactionQuantity";
import type { Transaction } from "@/types";

/** Formats GBP amounts as GBP; views pass ``useReportingCurrency().format`` (#9768). */
const gbpMoney: MoneyFormatter = (value, sourceCurrency) => money(value, sourceCurrency || "GBP");

export function formatTransactionAmount(
  transaction: Transaction,
  format: MoneyFormatter = gbpMoney,
): string {
  const price =
    typeof transaction.price_gbp === "number" && Number.isFinite(transaction.price_gbp)
      ? transaction.price_gbp
      : null;
  const units = transactionUnits(transaction);

  if (transaction.amount_minor != null) {
    // A missing (or empty) currency is GBP; a GBP amount is converted to the
    // reporting currency, any other is shown as it is.
    return format(transaction.amount_minor / 100, transaction.currency);
  }

  if (price == null) {
    return "";
  }

  if (units != null) {
    return format(price * units);
  }

  return "";
}

export function getTransactionRowKey(transaction: Transaction, index: number): string {
  return transaction.id ?? `${transaction.owner}-${transaction.date ?? ""}-${index}`;
}

export interface RealisedGainCell {
  text: string;
  className: string;
  title?: string;
}

export function formatRealisedGain(
  transaction: Transaction,
  format: MoneyFormatter = gbpMoney,
): RealisedGainCell {
  const gain = transaction.realised_gain_gbp;
  if (typeof gain === "number" && Number.isFinite(gain)) {
    const cost = transaction.cost_basis_gbp;
    return {
      text: format(gain),
      className: gain > 0 ? "text-positive" : gain < 0 ? "text-negative" : "text-gray",
      title:
        typeof cost === "number" ? `Cost basis ${format(cost)}` : undefined,
    };
  }
  const unmatched = transaction.unmatched_units;
  if (typeof unmatched === "number" && unmatched > 0) {
    return {
      text: "Unknown",
      className: "text-gray",
      title: `No purchase cost recorded for ${unmatched} of the units sold`,
    };
  }
  if (hasUnknownProceeds(transaction)) {
    return {
      text: "Unknown",
      className: "text-gray",
      title: "No sale proceeds recorded for this sale",
    };
  }
  return { text: "", className: "" };
}

/** The backend matched this sale's cost but could not value its proceeds. */
function hasUnknownProceeds(transaction: Transaction): boolean {
  return transaction.proceeds_gbp == null && typeof transaction.cost_basis_gbp === "number";
}

const INCOME_TYPES = new Set(["DIVIDEND", "DIVIDENDS", "INTEREST"]);

export interface TransactionsSummary {
  realisedGain: number;
  sellsWithUnknownGain: number;
  income: number;
  /** Estimated dividends left out of `income`: booked income already holds their cash. */
  estimatesLeftOut: number;
  /**
   * Fees paid, by the one definition shared with the Dashboard and Trading
   * Costs (#11690): each trade's recorded `fees` (already including any stamp
   * duty and FX charge) plus account charges (`FEES` less `FEES_REFUND`).
   */
  fees: number;
  /** Trades with no `fees` value: their cost is unknown, not 0. */
  tradesWithoutFees: number;
}

/** Trade types whose `fees` count, matching the backend all-in cost. */
export const TRADE_TYPES: ReadonlySet<string> = new Set(["BUY", "PURCHASE", "SELL"]);

/** Totals over the given rows; cash amounts come from `amount_minor` (pence). */
export function summariseTransactions(transactions: Transaction[]): TransactionsSummary {
  const summary: TransactionsSummary = {
    realisedGain: 0,
    sellsWithUnknownGain: 0,
    income: 0,
    estimatesLeftOut: 0,
    fees: 0,
    tradesWithoutFees: 0,
  };
  transactions.forEach((tx) => {
    const type = (tx.type ?? "").toUpperCase();
    const amount =
      typeof tx.amount_minor === "number" && Number.isFinite(tx.amount_minor)
        ? Math.abs(tx.amount_minor) / 100
        : 0;
    if (typeof tx.realised_gain_gbp === "number" && Number.isFinite(tx.realised_gain_gbp)) {
      summary.realisedGain += tx.realised_gain_gbp;
    } else if (type === "SELL" && ((tx.unmatched_units ?? 0) > 0 || hasUnknownProceeds(tx))) {
      summary.sellsWithUnknownGain += 1;
    }
    // Same rule as the backend and the Dividends page (#11086, #12019): an
    // `attribution_only` row says which holding paid, not that more cash came in.
    if (INCOME_TYPES.has(type)) {
      if (tx.attribution_only) summary.estimatesLeftOut += 1;
      else summary.income += amount;
    }
    if (TRADE_TYPES.has(type)) {
      if (typeof tx.fees === "number" && Number.isFinite(tx.fees)) {
        summary.fees += Math.abs(tx.fees);
      } else {
        summary.tradesWithoutFees += 1;
      }
    }
    if (type === "FEES") summary.fees += amount;
    if (type === "FEES_REFUND") summary.fees -= amount;
  });
  return summary;
}

/** A type filter value: "" for every type, else an upper-case transaction type. */
export type TradeSideFilter = string;

const TYPE_ALIASES: Record<string, ReadonlySet<string>> = {
  BUY: new Set(["BUY", "PURCHASE"]),
  SELL: new Set(["SELL", "SALE"]),
};

/** The filter value a row's type belongs to (PURCHASE reads as BUY, SALE as SELL). */
function canonicalType(type: string | null | undefined): string {
  const upper = (type ?? "").toUpperCase();
  for (const [canonical, aliases] of Object.entries(TYPE_ALIASES)) {
    if (aliases.has(upper)) return canonical;
  }
  return upper;
}

/** Every type present in the rows, as filter values, Buy and Sell first. */
export function transactionTypeOptions(transactions: Transaction[]): string[] {
  const found = new Set(transactions.map((tx) => canonicalType(tx.type ?? tx.kind)).filter(Boolean));
  const rest = [...found].filter((type) => type !== "BUY" && type !== "SELL").sort();
  return [...["BUY", "SELL"].filter((type) => found.has(type)), ...rest];
}

export type LedgerSortKey = "date" | "owner" | "account" | "ticker" | "type" | "amount";
export type LedgerSortDirection = "asc" | "desc";

export interface LedgerView {
  /** Type filter value; "" shows every type. */
  type: TradeSideFilter;
  /** Matches the ticker (or unresolved security reference), case-insensitively. */
  ticker: string;
  /** Matches the ticker, owner, account, type, instrument name, reason or comments, case-insensitively. */
  text: string;
  sortKey: LedgerSortKey;
  sortDirection: LedgerSortDirection;
}

export const DEFAULT_LEDGER_VIEW: LedgerView = {
  type: "",
  ticker: "",
  text: "",
  sortKey: "date",
  sortDirection: "desc",
};

/** The row's cash amount in pounds, or null when none is recorded. */
function ledgerAmount(tx: Transaction): number | null {
  if (typeof tx.amount_minor === "number" && Number.isFinite(tx.amount_minor)) {
    return tx.amount_minor / 100;
  }
  const units = transactionUnits(tx);
  if (typeof tx.price_gbp === "number" && Number.isFinite(tx.price_gbp) && units != null) {
    return tx.price_gbp * units;
  }
  return null;
}

function sortValue(tx: Transaction, key: LedgerSortKey): string | number | null {
  switch (key) {
    case "date":
      return tx.date || null;
    case "owner":
      return tx.owner || null;
    case "account":
      return tx.account || null;
    case "ticker":
      return tx.ticker || tx.security_ref || null;
    case "type":
      return tx.type || tx.kind || null;
    case "amount":
      return ledgerAmount(tx);
  }
}

/** Compare two values; a missing value always sorts last, whatever the direction. */
function compareValues(
  a: string | number | null,
  b: string | number | null,
  direction: LedgerSortDirection,
): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  const order = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
  return direction === "asc" ? order : -order;
}

/**
 * The rows the Ledger shows: filtered by type, ticker and text, then sorted.
 * Filtering covers every row, not just the visible page. Ties keep their
 * original order (`Array.prototype.sort` is stable).
 */
export function applyLedgerView(transactions: Transaction[], view: LedgerView): Transaction[] {
  const ticker = view.ticker.trim().toLowerCase();
  const text = view.text.trim().toLowerCase();
  const rows = transactions.filter((tx) => {
    if (view.type && canonicalType(tx.type ?? tx.kind) !== view.type.toUpperCase()) return false;
    if (ticker && !(tx.ticker || tx.security_ref || "").toLowerCase().includes(ticker)) return false;
    if (text) {
      const haystack = [
        tx.ticker,
        tx.owner,
        tx.account,
        tx.type,
        tx.instrument_name,
        tx.reason,
        tx.comments,
      ].join("\n").toLowerCase();
      if (!haystack.includes(text)) return false;
    }
    return true;
  });
  return rows.sort((a, b) =>
    compareValues(sortValue(a, view.sortKey), sortValue(b, view.sortKey), view.sortDirection),
  );
}

/**
 * Rows matching the type filter (all rows when `side` is empty), newest
 * first. Undated rows sink to the bottom; ties keep their original order.
 */
export function filterAndSortTransactions(
  transactions: Transaction[],
  side: TradeSideFilter,
): Transaction[] {
  return applyLedgerView(transactions, { ...DEFAULT_LEDGER_VIEW, type: side });
}

const CSV_HEADER = [
  "date",
  "owner",
  "account",
  "ticker",
  "instrument_name",
  "type",
  "amount",
  "currency",
  "units",
  "realised_gain_gbp",
  "reason",
  "id",
];

/** Quote a field; text starting with a formula character is prefixed so a spreadsheet reads it as text. */
function csvField(value: string | number | null | undefined): string {
  if (value == null) return "";
  let text = String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** CSV text for exactly the given rows, in the given order. */
export function transactionsToCsv(transactions: Transaction[]): string {
  const lines = transactions.map((tx) =>
    [
      tx.date,
      tx.owner,
      tx.account,
      tx.ticker || tx.security_ref,
      tx.instrument_name,
      tx.type || tx.kind,
      ledgerAmount(tx),
      tx.currency || "GBP",
      transactionUnits(tx),
      tx.realised_gain_gbp,
      tx.reason,
      tx.id,
    ]
      .map(csvField)
      .join(","),
  );
  return [CSV_HEADER.join(","), ...lines].join("\r\n");
}

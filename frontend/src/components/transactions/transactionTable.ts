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

export type TradeSideFilter = "" | "BUY" | "SELL";

const SIDE_TYPES: Record<Exclude<TradeSideFilter, "">, ReadonlySet<string>> = {
  BUY: new Set(["BUY", "PURCHASE"]),
  SELL: new Set(["SELL", "SALE"]),
};

/**
 * Rows matching the Buy/Sell filter (all rows when `side` is empty), newest
 * first. Undated rows sink to the bottom; ties keep their original order.
 */
export function filterAndSortTransactions(
  transactions: Transaction[],
  side: TradeSideFilter,
): Transaction[] {
  const allowed = side ? SIDE_TYPES[side] : null;
  const rows = allowed
    ? transactions.filter((tx) => allowed.has((tx.type ?? "").toUpperCase()))
    : [...transactions];
  return rows.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
}

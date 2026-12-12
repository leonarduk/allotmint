import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { formatDateISO } from "@/lib/date";
import { transactionUnits } from "@/lib/transactionQuantity";
import tableStyles from "@/styles/table.module.css";
import type { Transaction } from "@/types";
import { getOwnerDisplayName } from "@/utils/owners";
import type { MoneyFormatter } from "@/hooks/useReportingCurrency";
import {
  formatRealisedGain,
  formatTransactionAmount,
  getTransactionRowKey,
  type LedgerSortDirection,
  type LedgerSortKey,
} from "./transactionTable";
import { accountPagePath } from "@/routes/registry";
import { AccountLink } from "../AccountLink";

interface TransactionsTableProps {
  transactions: Transaction[];
  /** Formats GBP amounts in the reporting currency (#9768). */
  format: MoneyFormatter;
  ownerLookup: Map<string, string>;
  /** The account's display name, when it has one (#11551). */
  accountName?: (owner: string, account: string) => string | undefined;
  /** Whether the Accounts page, the one ledger editor, is there to link to. */
  canEdit: boolean;
  sortKey: LedgerSortKey;
  sortDirection: LedgerSortDirection;
  onSortChange: (key: LedgerSortKey) => void;
  pageSize: number;
  pageSizeOptions: number[];
  showingRangeLabel: string;
  currentPageDisplay: number;
  totalPagesDisplay: number;
  isFirstPage: boolean;
  isLastPage: boolean;
  onPageSizeChange: (pageSize: number) => void;
  onPreviousPage: () => void;
  onNextPage: () => void;
}

/** Marks interest this app booked, so it never reads as a bank credit (#11617). */
function GeneratedBadge({ transaction }: { transaction: Transaction }) {
  const { t } = useTranslation();
  const rate = transaction.generated_interest_rate;
  const period = transaction.generated_interest_period;
  return (
    <span
      className="ml-2 inline-block rounded border border-amber-500 px-1 text-xs text-amber-500"
      title={t("transactionsTable.generatedTitle", { rate, period })}
    >
      {t("transactionsTable.generated")}
      {rate != null && ` · ${rate}%`}
      {period && ` · ${period}`}
    </span>
  );
}

function SortableHeader({
  column,
  label,
  className,
  sortKey,
  sortDirection,
  onSortChange,
}: {
  column: LedgerSortKey;
  label: string;
  className: string;
  sortKey: LedgerSortKey;
  sortDirection: LedgerSortDirection;
  onSortChange: (key: LedgerSortKey) => void;
}) {
  const active = sortKey === column;
  return (
    <th
      className={className}
      aria-sort={active ? (sortDirection === "asc" ? "ascending" : "descending") : "none"}
    >
      <button type="button" onClick={() => onSortChange(column)}>
        {label}
        {active && (sortDirection === "asc" ? " ▲" : " ▼")}
      </button>
    </th>
  );
}

export function TransactionsTable({
  transactions,
  format,
  ownerLookup,
  accountName,
  canEdit,
  sortKey,
  sortDirection,
  onSortChange,
  pageSize,
  pageSizeOptions,
  showingRangeLabel,
  currentPageDisplay,
  totalPagesDisplay,
  isFirstPage,
  isLastPage,
  onPageSizeChange,
  onPreviousPage,
  onNextPage,
}: TransactionsTableProps) {
  const { t } = useTranslation();
  return (
    <>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "0.5rem",
          flexWrap: "wrap",
          gap: "0.75rem",
        }}
      >
        <label>
          {t("transactionsTable.rowsPerPage")}
          <select
            value={pageSize}
            onChange={(event) => onPageSizeChange(Number(event.target.value))}
            style={{ marginLeft: "0.5rem" }}
          >
            {pageSizeOptions.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
        <div
          className="flex-wrap-row"
          style={{ alignItems: "center", gap: "0.5rem" }}
        >
          <span>{showingRangeLabel}</span>
          <button type="button" onClick={onPreviousPage} disabled={isFirstPage}>
            {t("transactionsTable.previous")}
          </button>
          <span>
            {t("transactionsTable.pageOf", {
              current: currentPageDisplay,
              total: totalPagesDisplay,
            })}
          </span>
          <button type="button" onClick={onNextPage} disabled={isLastPage}>
            {t("transactionsTable.next")}
          </button>
        </div>
      </div>
      <div style={{ overflowX: "auto", maxWidth: "100%" }}>
      <table className={tableStyles.table}>
        <thead>
          <tr>
            <SortableHeader column="date" label={t("transactionsTable.date")} className={tableStyles.cell} sortKey={sortKey} sortDirection={sortDirection} onSortChange={onSortChange} />
            <SortableHeader column="owner" label={t("transactionsTable.owner")} className={tableStyles.cell} sortKey={sortKey} sortDirection={sortDirection} onSortChange={onSortChange} />
            <SortableHeader column="account" label={t("transactionsTable.account")} className={tableStyles.cell} sortKey={sortKey} sortDirection={sortDirection} onSortChange={onSortChange} />
            <SortableHeader column="ticker" label={t("transactionsTable.instrument")} className={tableStyles.cell} sortKey={sortKey} sortDirection={sortDirection} onSortChange={onSortChange} />
            <th className={tableStyles.cell}>{t("transactionsTable.instrumentName")}</th>
            <SortableHeader column="type" label={t("transactionsTable.type")} className={tableStyles.cell} sortKey={sortKey} sortDirection={sortDirection} onSortChange={onSortChange} />
            <SortableHeader column="amount" label={t("transactionsTable.amount")} className={`${tableStyles.cell} ${tableStyles.right}`} sortKey={sortKey} sortDirection={sortDirection} onSortChange={onSortChange} />
            <th className={`${tableStyles.cell} ${tableStyles.right}`}>{t("transactionsTable.shares")}</th>
            <th
              className={`${tableStyles.cell} ${tableStyles.right}`}
              title={t("transactionsPage.realisedGainCaveat")}
            >
              {t("transactionsTable.gainLoss")}
            </th>
            {canEdit && <th className={tableStyles.cell}>{t("transactionsTable.actions")}</th>}
          </tr>
        </thead>
        <tbody>
          {transactions.length === 0 ? (
            <tr>
              <td className={tableStyles.cell} colSpan={canEdit ? 10 : 9} style={{ textAlign: "center" }}>
                {t("transactionsTable.empty")}
              </td>
            </tr>
          ) : (
            transactions.map((transaction, index) => {
              const key = getTransactionRowKey(transaction, index);
              const gain = formatRealisedGain(transaction, format);

              return (
                <tr key={key}>
                  <td className={tableStyles.cell}>
                    {transaction.date ? formatDateISO(new Date(transaction.date)) : ""}
                  </td>
                  <td className={tableStyles.cell}>
                    {getOwnerDisplayName(
                      ownerLookup,
                      transaction.owner ?? null,
                      transaction.owner ?? "—",
                    )}
                  </td>
                  <td className={tableStyles.cell}>
                    <AccountLink
                      owner={transaction.owner}
                      account={transaction.account}
                    >
                      {accountName?.(transaction.owner ?? "", transaction.account ?? "") ??
                        transaction.account}
                    </AccountLink>
                  </td>
                  <td className={tableStyles.cell}>
                    {/* security_ref is an unresolved Portfolio Performance reference,
                        not a ticker, so only a real ticker links to research. */}
                    {transaction.ticker ? (
                      <Link to={`/research/${encodeURIComponent(transaction.ticker)}`}>
                        {transaction.ticker}
                      </Link>
                    ) : (
                      transaction.security_ref || ""
                    )}
                  </td>
                  <td className={tableStyles.cell}>{transaction.instrument_name || ""}</td>
                  <td className={tableStyles.cell}>
                    {transaction.type || transaction.kind}
                    {transaction.generated_interest && (
                      <GeneratedBadge transaction={transaction} />
                    )}
                  </td>
                  <td className={`${tableStyles.cell} ${tableStyles.right}`}>
                    {formatTransactionAmount(transaction, format)}
                  </td>
                  <td className={`${tableStyles.cell} ${tableStyles.right}`}>
                    {transactionUnits(transaction) ?? ""}
                  </td>
                  <td
                    className={`${tableStyles.cell} ${tableStyles.right} ${gain.className}`}
                    title={gain.title}
                  >
                    {gain.text}
                  </td>
                  {canEdit && (
                    <td className={tableStyles.cell}>
                      {transaction.owner && transaction.account && (
                        <Link
                          to={accountPagePath(transaction.owner, transaction.account, transaction.id)}
                        >
                          {t("transactionsPage.editInAccounts")}
                        </Link>
                      )}
                    </td>
                  )}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
      </div>
    </>
  );
}

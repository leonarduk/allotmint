import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import ExportCsvButton from "../components/ExportCsvButton";
import { TRADE_TYPES, filterAndSortTransactions } from "../components/transactions/transactionTable";
import tableStyles from "../styles/table.module.css";
import type { TransactionWithCompliance } from "../types";

/** A buy or sell, read as the backend does: `type`, else `kind`. */
function isTrade(row: TransactionWithCompliance): boolean {
  const action = row.type?.trim() || row.kind?.trim() || "";
  return TRADE_TYPES.has(action.toUpperCase());
}

/** Query parameter for "show all ledger rows", so a link restores the view. */
const SHOW_ALL_PARAM = "showAll";

/** What the instrument cell shows for a trade. */
const instrumentOf = (trade: TransactionWithCompliance) =>
  trade.ticker || trade.instrument_name || trade.security_ref;

type Props = {
  trades: TransactionWithCompliance[];
  requested: Record<string, boolean>;
  onRequest: (ticker: string) => void;
};

function TradeRow({ trade, requested, onRequest }: Omit<Props, "trades"> & { trade: TransactionWithCompliance }) {
  const { t } = useTranslation();
  const { ticker } = trade;
  const needsApproval = trade.warnings.some((w) => w.includes("without approval"));
  // `.table tr` is nowrap on narrow screens; long names and warnings must wrap.
  const wrap = `${tableStyles.cell} whitespace-normal`;
  return (
    <tr>
      <td className={`${tableStyles.cell} whitespace-nowrap`}>{trade.date}</td>
      <td className={wrap}>{instrumentOf(trade)}</td>
      <td className={tableStyles.cell}>{trade.type || trade.kind}</td>
      <td className={wrap}>
        {trade.warnings.join("; ")}
        {needsApproval && ticker && (
          <button className="mt-1 block" onClick={() => onRequest(ticker)} disabled={requested[ticker]}>
            {requested[ticker] ? t("tradeCompliance.requested") : t("tradeCompliance.requestApproval")}
          </button>
        )}
      </td>
    </tr>
  );
}

/**
 * The checked ledger, newest first. Only trades and flagged rows show until
 * the owner asks for the rest (#12052).
 */
export default function CheckedTradesTable({ trades, requested, onRequest }: Props) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const showAll = params.get(SHOW_ALL_PARAM) === "1";
  const setShowAll = (on: boolean) =>
    setParams(
      (current) => {
        const updated = new URLSearchParams(current);
        if (on) updated.set(SHOW_ALL_PARAM, "1");
        else updated.delete(SHOW_ALL_PARAM);
        return updated;
      },
      { replace: true },
    );
  const rows = filterAndSortTransactions(
    showAll ? trades : trades.filter((row) => row.warnings.length > 0 || isTrade(row)),
    "",
  ) as TransactionWithCompliance[];
  const headings = ["date", "instrument", "type", "warnings"] as const;
  const csvRows = rows.map((trade) => [
    trade.date,
    instrumentOf(trade),
    trade.type || trade.kind,
    trade.warnings.join("; "),
  ]);

  return (
    <section className="space-y-2">
      <h2 className="text-xl">{t("tradingCompliance.checkedTrades")}</h2>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
        {t("tradeCompliance.showAll")}
      </label>
      <ExportCsvButton
        filename="trade-compliance-checks"
        label={t("tradingCompliance.checkedTrades")}
        headers={headings.map((key) => t(`tradeCompliance.${key}`))}
        rows={csvRows}
      />
      {rows.length === 0 ? (
        <p>{t("tradeCompliance.noTrades")}</p>
      ) : (
        <div className={tableStyles.scrollContainer}>
          {/* w-full!: the shared mobile max-content width would push warnings off-screen. */}
          <table className={`${tableStyles.table} w-full! text-left text-sm`}>
            <thead>
              <tr>
                {headings.map((key) => (
                  <th key={key} className={tableStyles.cell}>
                    {t(`tradeCompliance.${key}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((trade, idx) => (
                <TradeRow key={trade.id ?? idx} trade={trade} requested={requested} onRequest={onRequest} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

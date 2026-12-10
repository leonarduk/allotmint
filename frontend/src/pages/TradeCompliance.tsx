import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getTransactionsWithCompliance, requestApproval } from "../api";
import type { TransactionWithCompliance } from "../types";
import ComplianceWarnings from "./ComplianceWarnings";

/** The Checks tab: the owner's compliance summary above their checked trades. */
export default function TradeCompliance({ owner }: { owner: string }) {
  const { t } = useTranslation();
  const [trades, setTrades] = useState<TransactionWithCompliance[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [requested, setRequested] = useState<Record<string, boolean>>({});

  useEffect(() => {
    getTransactionsWithCompliance(owner)
      .then((res) => {
        setTrades(res.transactions);
        setError(null);
      })
      .catch((e) => {
        setError(e instanceof Error ? e.message : String(e));
        // Empty, not null ("still loading"): the summary then lists every warning.
        setTrades([]);
      });
  }, [owner]);

  const handleRequest = (ticker: string) => {
    requestApproval(owner, ticker)
      .then(() => {
        setRequested((r) => ({ ...r, [ticker]: true }));
      })
      .catch((e) => console.error("request approval failed", e));
  };

  return (
    <>
      <ComplianceWarnings
        owner={owner}
        tradeWarnings={trades && new Set(trades.flatMap((trade) => trade.warnings))}
      />
      {error && <p style={{ color: "red" }}>{error}</p>}
      {trades && trades.length > 0 && (
        <section>
          <h2 className="text-xl">{t("tradingCompliance.checkedTrades")}</h2>
          <table style={{ width: "100%", marginTop: "1rem" }}>
            <thead>
              <tr>
                <th>{t("tradeCompliance.date")}</th>
                <th>{t("tradeCompliance.ticker")}</th>
                <th>{t("tradeCompliance.type")}</th>
                <th>{t("tradeCompliance.warnings")}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {trades.map((trade, idx) => (
                <tr key={idx}>
                  <td>{trade.date}</td>
                  <td>{trade.ticker}</td>
                  <td>{trade.type || trade.kind}</td>
                  <td>{trade.warnings.join("; ")}</td>
                  <td>
                    {trade.warnings.some((w) => w.includes("without approval")) &&
                      trade.ticker && (
                        <button
                          onClick={() => handleRequest(trade.ticker!)}
                          disabled={requested[trade.ticker!]}
                        >
                          {requested[trade.ticker!]
                            ? t("tradeCompliance.requested")
                            : t("tradeCompliance.requestApproval")}
                        </button>
                      )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}

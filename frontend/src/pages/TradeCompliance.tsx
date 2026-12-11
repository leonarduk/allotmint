import { useEffect, useState } from "react";
import { getTransactionsWithCompliance, requestApproval } from "../api";
import type { TransactionWithCompliance } from "../types";
import CheckedTradesTable from "./CheckedTradesTable";
import ComplianceWarnings from "./ComplianceWarnings";

/** The Checks tab: the owner's compliance summary above their checked trades. */
export default function TradeCompliance({ owner }: { owner: string }) {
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
        <CheckedTradesTable trades={trades} requested={requested} onRequest={handleRequest} />
      )}
    </>
  );
}

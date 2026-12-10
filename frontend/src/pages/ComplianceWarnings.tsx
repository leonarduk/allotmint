import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { complianceForOwner } from "../api";
import type { ComplianceResult } from "../types";
import EmptyState from "../components/EmptyState";

type Props = {
  owner: string;
  /** Warnings already shown against a trade; null while the trades load. */
  tradeWarnings: ReadonlySet<string> | null;
};

/**
 * The owner's compliance summary on the Checks tab. A warning listed against a
 * checked trade below is not repeated here; any other one still is (#12004).
 */
export default function ComplianceWarnings({ owner, tradeWarnings }: Props) {
  const { t } = useTranslation();
  const [result, setResult] = useState<ComplianceResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    complianceForOwner(owner)
      .then((res) => {
        setResult(res);
        setError(null);
      })
      .catch((e) => {
        setResult(null);
        setError(e instanceof Error ? e.message : String(e));
      });
  }, [owner]);

  if (error) return <p style={{ color: "red" }}>{error}</p>;
  if (!result) return null;

  const warnings = [...new Set(result.warnings)];
  const elsewhere = tradeWarnings ? warnings.filter((w) => !tradeWarnings.has(w)) : [];
  const month = new Date().toISOString().slice(0, 7);
  const used = result.trade_counts?.[month] ?? 0;
  const holdings = Object.entries(result.hold_countdowns ?? {});

  return (
    <section className="space-y-4">
      {warnings.length === 0 && <EmptyState message={t("complianceWarnings.none")} />}
      {tradeWarnings && elsewhere.length < warnings.length && (
        <p>{t("tradingCompliance.warningsInTable")}</p>
      )}
      {elsewhere.length > 0 && (
        <ul>
          {elsewhere.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      {holdings.length > 0 && (
        <div>
          <h2 className="text-xl">{t("complianceWarnings.holdingPeriods")}</h2>
          <ul>
            {holdings.map(([ticker, days]) => (
              <li key={ticker}>
                {t("complianceWarnings.daysRemaining", { ticker, count: days })}
              </li>
            ))}
          </ul>
        </div>
      )}
      {typeof result.trades_remaining === "number" && (
        <p>
          {t("complianceWarnings.tradesThisMonth", {
            used,
            max: used + result.trades_remaining,
            remaining: result.trades_remaining,
          })}
        </p>
      )}
    </section>
  );
}

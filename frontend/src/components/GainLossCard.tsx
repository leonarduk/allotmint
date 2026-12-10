import { useTranslation } from "react-i18next";
import { TrendingUp } from "lucide-react";
import { percent } from "../lib/money";
import type { GainFigure, GainPeriod } from "../lib/gainPeriod";
import { useGainPeriod } from "../hooks/useGainPeriod";
import { SummaryCard } from "./SummaryCard";

const PERIODS = [
  { period: "1d", button: "portfolioSummary.gainPeriod1d", label: "portfolioSummary.gainLoss1d" },
  { period: "1y", button: "portfolioSummary.gainPeriod1y", label: "portfolioSummary.gainLoss1y" },
] as const;

type Props = {
  figures: Record<GainPeriod, GainFigure>;
  formatMoney: (value: number) => string;
};

/** The change over 1 day or 1 year, with a toggle between the two (#11953). */
export function GainLossCard({ figures, formatMoney }: Props) {
  const { t } = useTranslation();
  const [period, setPeriod] = useGainPeriod();
  const figure = figures[period];
  const ok = figure.status === "ok" ? figure : null;
  const color = ok
    ? ok.gbp >= 0
      ? "var(--gain-positive)"
      : "var(--gain-negative)"
    : undefined;
  const note =
    figure.status === "unavailable"
      ? t(`portfolioSummary.gainUnavailable.${figure.reason}`)
      : ok?.since
        ? t("portfolioSummary.gainSince", { date: ok.since })
        : undefined;
  let secondary: string | undefined;
  if (ok && ok.pct !== null) {
    const pct = percent(ok.pct);
    secondary = ok.timeWeighted ? t("portfolioSummary.gainTimeWeighted", { pct }) : `(${pct})`;
  }

  return (
    <SummaryCard
      label={t(PERIODS.find((entry) => entry.period === period)!.label)}
      icon={<TrendingUp size={20} />}
      value={ok ? formatMoney(ok.gbp) : figure.status === "loading" ? "…" : "—"}
      accentColor={color}
      secondary={secondary}
      note={note}
    >
      <div
        role="group"
        aria-label={t("portfolioSummary.gainPeriodLabel")}
        style={{ display: "flex", gap: "0.25rem", marginTop: "0.25rem" }}
      >
        {PERIODS.map((entry) => (
          <button
            key={entry.period}
            type="button"
            aria-pressed={period === entry.period}
            onClick={() => setPeriod(entry.period)}
            style={{
              fontSize: "0.75rem",
              padding: "0.1rem 0.5rem",
              cursor: "pointer",
              border: "1px solid var(--summary-card-border)",
              borderRadius: "4px",
              background: period === entry.period ? "var(--summary-card-border)" : "transparent",
              color: "var(--summary-card-value)",
              fontWeight: period === entry.period ? "bold" : "normal",
            }}
          >
            {t(entry.button)}
          </button>
        ))}
      </div>
    </SummaryCard>
  );
}

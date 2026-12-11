import { useTranslation } from "react-i18next";
import type { Account } from "../types";
import { useReportingCurrency } from "../hooks/useReportingCurrency";
import { ReportingCurrencyNote } from "./ReportingCurrencyNote";
import { isCashInstrument } from "../lib/instruments";
import { dayChangeShift } from "../lib/dayChange";
import { FX_RATE_SOURCE_MISSING } from "../lib/fxRateSource";
import type { GainFigure, GainPeriod } from "../lib/gainPeriod";
import { GainLossCard } from "./GainLossCard";
import HowWorkedOut from "./HowWorkedOut";
import PortfolioTotalWorking from "./PortfolioTotalWorking";
import { SummaryCard } from "./SummaryCard";
import { LineChart, PiggyBank, Wallet } from "lucide-react";

export type PortfolioTotals = {
  /** The accounts these totals were added up from, shown as the working (#12098). */
  accounts: Account[];
  totalValue: number;
  totalStockValue: number;
  totalCash: number;
  /** Sum of negative (overdrawn) cash balances, as a negative number; 0 when none. Already inside totalCash. */
  overdrawnCashGbp: number;
  totalDayChange: number;
  totalDayChangePct: number;
  /** Value the day change is measured from: total less each holding's day shift. */
  dayChangeBase: number;
  /** Non-cash holdings with no FX rate at all (fx_rate_source "missing",
   * #9664): the backend leaves them unpriced, so they are already absent
   * from totalValue -- this only says why (#9730). */
  missingFxHoldingCount: number;
};

// eslint-disable-next-line react-refresh/only-export-components
export function computePortfolioTotals(accounts: Account[]): PortfolioTotals {
  let totalValue = 0;
  let totalStockValue = 0;
  let totalCash = 0;
  let overdrawnCashGbp = 0;
  let totalDayChange = 0;
  let totalShift = 0;
  let missingFxHoldingCount = 0;

  for (const acct of accounts) {
    totalValue += acct.value_estimate_gbp ?? 0;
    for (const h of acct.holdings ?? []) {
      const market = h.market_value_gbp ?? 0;
      const isCash = isCashInstrument({
        instrument_type: h.instrument_type,
        ticker: h.ticker,
      });

      if (isCash) {
        totalCash += market;
        if (market < 0) overdrawnCashGbp += market;
      } else {
        totalStockValue += market;
        if (h.fx_rate_source === FX_RATE_SOURCE_MISSING) missingFxHoldingCount += 1;
      }
      totalDayChange += h.day_change_gbp ?? 0;
      totalShift += dayChangeShift(h);
    }
  }

  const dayChangeBase = totalValue - totalShift;
  const totalDayChangePct =
    dayChangeBase !== 0 ? (totalDayChange / dayChangeBase) * 100 : 0;

  return {
    accounts,
    totalValue,
    totalStockValue,
    totalCash,
    overdrawnCashGbp,
    totalDayChange,
    totalDayChangePct,
    dayChangeBase,
    missingFxHoldingCount,
  };
}

type Props = {
  totals: PortfolioTotals;
  gain: Record<GainPeriod, GainFigure>;
};

export function PortfolioSummary({ totals, gain }: Props) {
  const {
    totalValue,
    totalStockValue,
    totalCash,
    overdrawnCashGbp,
    missingFxHoldingCount,
  } = totals;
  const reporting = useReportingCurrency();
  const { t } = useTranslation();

  // The backend leaves a holding with no FX rate unpriced, so it adds nothing
  // to the total value; say so rather than let the total read as complete (#9730).
  const valueNote =
    missingFxHoldingCount > 0
      ? t("portfolioSummary.excludesNoFx", { count: missingFxHoldingCount })
      : undefined;

  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: "1.5rem",
        margin: "1rem 0",
        padding: "1rem",
        backgroundColor: "var(--summary-card-bg)",
        border: "1px solid var(--summary-card-border)",
        borderRadius: "6px",
      }}
    >
      <SummaryCard
        label={t("portfolioSummary.stockValue")}
        icon={<LineChart size={20} />}
        value={reporting.format(totalStockValue)}
      />
      <SummaryCard
        label={t("portfolioSummary.totalCash")}
        icon={<Wallet size={20} />}
        value={reporting.format(totalCash)}
        note={
          overdrawnCashGbp < 0
            ? t("portfolioSummary.overdrawnCash", {
                amount: reporting.format(overdrawnCashGbp),
              })
            : undefined
        }
      />
      <SummaryCard
        label={t("portfolioSummary.totalValue")}
        icon={<PiggyBank size={20} />}
        value={reporting.format(totalValue)}
        note={valueNote}
      />
      <GainLossCard figures={gain} formatMoney={reporting.format} />
      <ReportingCurrencyNote reporting={reporting} />
      <div style={{ flexBasis: "100%" }}>
        <HowWorkedOut
          figure={t("portfolioSummary.totalValue")}
          testId="total-value-working"
        >
          {() => (
            <PortfolioTotalWorking totals={totals} reporting={reporting} />
          )}
        </HowWorkedOut>
      </div>
    </div>
  );
}

export default PortfolioSummary;

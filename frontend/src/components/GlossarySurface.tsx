import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";

import {
  getAlphaVsBenchmark,
  getGroupAlphaVsBenchmark,
  getGroupMaxDrawdown,
  getGroupTrackingError,
  getMaxDrawdown,
  getTrackingError,
} from "../api";
import {
  TECHNICALS_GLOSSARY,
  TECHNICALS_GLOSSARY_ANCHOR,
} from "../lib/technicalsGlossary";
import {
  RETIREMENT_GLOSSARY,
  RETIREMENT_GLOSSARY_ANCHOR,
} from "../lib/retirementGlossary";
import { useMenuView } from "../lib/menuView";
import { PLOT_GLOSSARY, PLOT_GUIDE_ANCHOR } from "../lib/plotGlossary";
import {
  DEFAULT_BENCHMARK,
  DEFAULT_DAYS,
  type GlossaryContextParams,
} from "../lib/glossary";
import type {
  AlphaResponse,
  MaxDrawdownResponse,
  TrackingErrorResponse,
} from "../types";

const percentFormatter = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
});

const numberFormatter = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 2,
});

const formatPercent = (value: number | null | undefined) => {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "—";
  }
  return percentFormatter.format(value);
};

const formatNumber = (value: number | null | undefined) => {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "—";
  }
  return numberFormatter.format(value);
};

interface GlossarySurfaceProps extends GlossaryContextParams {
  /** Entry to scroll to once the surface has rendered. */
  anchor?: string | null;
  /** Page mode only: where the "back" link at the top of the surface goes. */
  backTo?: string | null;
  /** Id for the <h1>, so a dialog can label itself by it. */
  headingId?: string;
  className?: string;
}

/**
 * The metrics glossary itself: every anchor the rest of the app links to
 * (#11616). Rendered full-page at /metrics-explained and inside the modal, so
 * the two can never drift apart.
 */
export function GlossarySurface({
  owner = null,
  group = null,
  benchmark = DEFAULT_BENCHMARK,
  days = DEFAULT_DAYS,
  anchor = null,
  backTo = null,
  headingId = "glossary-heading",
  className = "space-y-10",
}: GlossarySurfaceProps) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  // The planner menu's reader came for these, not the ratios (#12132).
  const retirementFirst = useMenuView() === "simple";

  // InfoTip "Learn more" links and the modal both name an entry (e.g.
  // #golden-death-cross). The lookup is scoped to this surface so the modal
  // and the page cannot fight over the same ids if both are ever mounted.
  useEffect(() => {
    if (!anchor) return;
    // Matched by id rather than with a `[id="..."]` selector: the fragment is
    // decoded from the URL, and escaping it correctly is not worth the risk for
    // a list this size.
    const target = Array.from(
      rootRef.current?.querySelectorAll<HTMLElement>("[id]") ?? [],
    ).find((element) => element.id === anchor);
    target?.scrollIntoView?.({ block: "start" });
  }, [anchor]);

  const [alphaData, setAlphaData] = useState<AlphaResponse | null>(null);
  const [trackingData, setTrackingData] = useState<TrackingErrorResponse | null>(
    null,
  );
  const [drawdownData, setDrawdownData] = useState<MaxDrawdownResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const hasContext = Boolean(owner || group);

  useEffect(() => {
    if (!hasContext) {
      setAlphaData(null);
      setTrackingData(null);
      setDrawdownData(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    // Group alpha/tracking error come from the combined group portfolio
    // series (see getGroupAlphaVsBenchmark / getGroupTrackingError in
    // api.ts), so they are valid aggregates -- not an average of each
    // member's alpha -- and are shown here exactly as for an owner.
    const loadMetrics = group
      ? Promise.all([
          getGroupAlphaVsBenchmark(group, benchmark, days),
          getGroupTrackingError(group, benchmark, days),
          getGroupMaxDrawdown(group, days),
        ])
      : owner
      ? Promise.all([
          getAlphaVsBenchmark(owner, benchmark, days),
          getTrackingError(owner, benchmark, days),
          getMaxDrawdown(owner, days),
        ])
      : Promise.resolve<[AlphaResponse, TrackingErrorResponse, MaxDrawdownResponse]>(
          [
            { alpha_vs_benchmark: null, benchmark, series: [] },
            { tracking_error: null, benchmark, active_returns: [] },
            { max_drawdown: null, series: [] },
          ],
        );

    loadMetrics
      .then(([alpha, tracking, drawdown]) => {
        if (cancelled) return;
        setAlphaData(alpha);
        setTrackingData(tracking);
        setDrawdownData(drawdown);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err : new Error(String(err)));
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [owner, group, benchmark, days, hasContext]);

  const contextDescription = useMemo(() => {
    if (group) return t("metricsExplanation.groupContext", { group });
    if (owner) return t("metricsExplanation.ownerContext", { owner });
    return t("metricsExplanation.noContext");
  }, [group, owner, t]);

  const alphaSeries = alphaData?.series ?? [];
  const alphaLatest = alphaSeries.length
    ? alphaSeries[alphaSeries.length - 1]
    : null;
  const activeReturns = trackingData?.active_returns ?? [];
  const drawdownSeries = drawdownData?.series ?? [];

  const retirementTerms = (
    <section className="space-y-4" id={RETIREMENT_GLOSSARY_ANCHOR}>
      <h2 className="text-2xl font-semibold">
        {t("metricsExplanation.sections.retirement.title", "Retirement terms")}
      </h2>
      <p>
        {t(
          "metricsExplanation.sections.retirement.intro",
          "Plain-English meanings of the terms used on Pension Forecast and Tax & Cash. Information only, not advice: check your own situation with GOV.UK or a regulated adviser."
        )}
      </p>
      <div className="space-y-4">
        {RETIREMENT_GLOSSARY.map((entry) => (
          <div id={entry.id} key={entry.id}>
            <h3 className="text-lg font-semibold">
              {t(`metricsExplanation.sections.retirement.${entry.key}.title`, entry.title)}
            </h3>
            <p className="text-sm text-gray-300">
              {t(`metricsExplanation.sections.retirement.${entry.key}.detail`, entry.detail)}
            </p>
          </div>
        ))}
      </div>
    </section>
  );

  return (
    <div ref={rootRef} className={className}>
      <header className="space-y-2">
        {backTo && (
          <Link to={backTo} className="inline-block text-blue-500 hover:underline">
            {t("metricsExplanation.backLink")}
          </Link>
        )}
        <h1 id={headingId} className="text-3xl font-bold">
          {t("metricsExplanation.title")}
        </h1>
        <p className="text-lg text-gray-300">{contextDescription}</p>
        <p className="text-sm text-gray-400">
          {t("metricsExplanation.parameters", { benchmark, days })}
        </p>
      </header>

      {!hasContext && (
        <p className="rounded border border-slate-700 bg-slate-900/60 p-4 text-sm text-gray-300">
          {t("metricsExplanation.missingContext")}
        </p>
      )}

      {error && (
        <p className="rounded border border-red-500 bg-red-950/40 p-4 text-sm text-red-200">
          {t("metricsExplanation.loadError", { message: error.message })}
        </p>
      )}

      {loading && (
        <p className="text-sm text-gray-400">{t("metricsExplanation.loading")}</p>
      )}

      {retirementFirst && retirementTerms}

        <section className="space-y-4" id="alpha-vs-benchmark">
        <h2 className="text-2xl font-semibold">
          {t("metricsExplanation.sections.alpha.title")}
        </h2>
        <p>{t("metricsExplanation.sections.alpha.summary")}</p>

        <div className="rounded border border-slate-700 bg-slate-900/60 p-4">
          <h3 className="text-xl font-semibold">
            {t("metricsExplanation.sections.alpha.headline")}
          </h3>
          <p className="text-sm text-gray-300">
            {hasContext
            ? t("metricsExplanation.sections.alpha.detail", {
              alpha: formatPercent(alphaData?.alpha_vs_benchmark ?? null),
              portfolio: formatPercent(
                alphaLatest?.portfolio_cumulative_return ??
                  alphaData?.portfolio_cumulative_return ??
                  null,
              ),
              benchmark: formatPercent(
                alphaLatest?.benchmark_cumulative_return ??
                  alphaData?.benchmark_cumulative_return ??
                  null,
              ),
            })
            : t("metricsExplanation.noContextValues")}
          </p>
          <pre className="mt-3 overflow-auto rounded bg-slate-950/60 p-3 text-sm text-slate-200">
            {`Alpha = (Π (1 + r_portfolio)) - (Π (1 + r_benchmark))`}
          </pre>
        </div>

        {alphaSeries.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.alpha.breakdownHeading")}
            </h3>
            <p className="text-sm text-gray-300">
              {t("metricsExplanation.sections.alpha.breakdownIntro")}
            </p>
            <div className="max-h-80 overflow-auto rounded border border-slate-700">
              <table className="min-w-full divide-y divide-slate-700 text-sm">
                <thead className="bg-slate-900/80">
                  <tr>
                    <th className="px-3 py-2 text-left font-semibold">
                      {t("metricsExplanation.dateColumn")}
                    </th>
                    <th className="px-3 py-2 text-right font-semibold">
                      {t("metricsExplanation.portfolioCumulative")}
                    </th>
                    <th className="px-3 py-2 text-right font-semibold">
                      {t("metricsExplanation.benchmarkCumulative")}
                    </th>
                    <th className="px-3 py-2 text-right font-semibold">
                      {t("metricsExplanation.alphaCumulative")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {alphaSeries.map((row) => (
                    <tr key={row.date}>
                      <td className="whitespace-nowrap px-3 py-2">{row.date}</td>
                      <td className="px-3 py-2 text-right">
                        {formatPercent(row.portfolio_cumulative_return)}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {formatPercent(row.benchmark_cumulative_return)}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {formatPercent(row.excess_cumulative_return)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

        <section className="space-y-4" id="tracking-error">
        <h2 className="text-2xl font-semibold">
          {t("metricsExplanation.sections.trackingError.title")}
        </h2>
        <p>{t("metricsExplanation.sections.trackingError.summary")}</p>

        <div className="rounded border border-slate-700 bg-slate-900/60 p-4">
          <h3 className="text-xl font-semibold">
            {t("metricsExplanation.sections.trackingError.headline")}
          </h3>
          <p className="text-sm text-gray-300">
            {hasContext
            ? t("metricsExplanation.sections.trackingError.detail", {
              trackingError: formatPercent(trackingData?.tracking_error ?? null),
              dailyStd: formatPercent(
                (trackingData?.daily_active_standard_deviation ?? null) ?? null,
              ),
            })
            : t("metricsExplanation.noContextValues")}
          </p>
          <pre className="mt-3 overflow-auto rounded bg-slate-950/60 p-3 text-sm text-slate-200">
            {`Tracking Error = √252 × σ(r_portfolio − r_benchmark)`}
          </pre>
        </div>

        {activeReturns.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.trackingError.breakdownHeading")}
            </h3>
            <p className="text-sm text-gray-300">
              {t("metricsExplanation.sections.trackingError.breakdownIntro")}
            </p>
            <div className="max-h-80 overflow-auto rounded border border-slate-700">
              <table className="min-w-full divide-y divide-slate-700 text-sm">
                <thead className="bg-slate-900/80">
                  <tr>
                    <th className="px-3 py-2 text-left font-semibold">
                      {t("metricsExplanation.dateColumn")}
                    </th>
                    <th className="px-3 py-2 text-right font-semibold">
                      {t("metricsExplanation.portfolioReturn")}
                    </th>
                    <th className="px-3 py-2 text-right font-semibold">
                      {t("metricsExplanation.benchmarkReturn")}
                    </th>
                    <th className="px-3 py-2 text-right font-semibold">
                      {t("metricsExplanation.activeReturn")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {activeReturns.map((row) => (
                    <tr key={row.date}>
                      <td className="whitespace-nowrap px-3 py-2">{row.date}</td>
                      <td className="px-3 py-2 text-right">
                        {formatPercent(row.portfolio_return)}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {formatPercent(row.benchmark_return)}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {formatPercent(row.active_return)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      <section className="space-y-4" id="max-drawdown">
        <h2 className="text-2xl font-semibold">
          {t("metricsExplanation.sections.maxDrawdown.title")}
        </h2>
        <p>{t("metricsExplanation.sections.maxDrawdown.summary")}</p>

        <div className="rounded border border-slate-700 bg-slate-900/60 p-4">
          <h3 className="text-xl font-semibold">
            {t("metricsExplanation.sections.maxDrawdown.headline")}
          </h3>
          <p className="text-sm text-gray-300">
            {hasContext
            ? t("metricsExplanation.sections.maxDrawdown.detail", {
              drawdown: formatPercent(drawdownData?.max_drawdown ?? null),
              peakDate: drawdownData?.peak?.date ?? t("metricsExplanation.notAvailable"),
              peakValue: formatNumber(drawdownData?.peak?.value ?? null),
              troughDate:
                drawdownData?.trough?.date ?? t("metricsExplanation.notAvailable"),
              troughValue: formatNumber(drawdownData?.trough?.value ?? null),
            })
            : t("metricsExplanation.noContextValues")}
          </p>
          <pre className="mt-3 overflow-auto rounded bg-slate-950/60 p-3 text-sm text-slate-200">
            {`Max Drawdown = min_t (Portfolio Value_t ÷ Rolling Peak_t − 1)`}
          </pre>
        </div>

        {drawdownSeries.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.maxDrawdown.breakdownHeading")}
            </h3>
            <p className="text-sm text-gray-300">
              {t("metricsExplanation.sections.maxDrawdown.breakdownIntro")}
            </p>
            <div className="max-h-80 overflow-auto rounded border border-slate-700">
              <table className="min-w-full divide-y divide-slate-700 text-sm">
                <thead className="bg-slate-900/80">
                  <tr>
                    <th className="px-3 py-2 text-left font-semibold">
                      {t("metricsExplanation.dateColumn")}
                    </th>
                    <th className="px-3 py-2 text-right font-semibold">
                      {t("metricsExplanation.portfolioValue")}
                    </th>
                    <th className="px-3 py-2 text-right font-semibold">
                      {t("metricsExplanation.runningPeak")}
                    </th>
                    <th className="px-3 py-2 text-right font-semibold">
                      {t("metricsExplanation.drawdownColumn")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {drawdownSeries.map((row) => (
                    <tr key={row.date}>
                      <td className="whitespace-nowrap px-3 py-2">{row.date}</td>
                      <td className="px-3 py-2 text-right">
                        {formatNumber(row.portfolio_value)}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {formatNumber(row.running_max)}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {formatPercent(row.drawdown)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      <section className="space-y-4">
        <h2 className="text-2xl font-semibold">
          {t("metricsExplanation.sections.otherPerformance.title", "More performance measures")}
        </h2>
        <p>
          {t(
            "metricsExplanation.sections.otherPerformance.intro",
            "These also appear on the Performance page but don't need live data to explain."
          )}
        </p>
        <div className="space-y-4">
          <div id="time-weighted-return">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.otherPerformance.twr.title", "Time-Weighted Return")}
            </h3>
            <p className="text-sm text-gray-300">
              {t(
                "metricsExplanation.sections.otherPerformance.twr.detail",
                "Time-weighted return measures the portfolio's compounded growth rate over the selected period by linking together each sub-period's return. It removes the effect of the timing and size of deposits and withdrawals, so it reflects how the underlying investments performed rather than when money moved in or out."
              )}
            </p>
          </div>
          <div id="xirr">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.otherPerformance.xirr.title", "XIRR")}
            </h3>
            <p className="text-sm text-gray-300">
              {t(
                "metricsExplanation.sections.otherPerformance.xirr.detail",
                "XIRR is the annualised internal rate of return calculated from the portfolio's actual dated cash flows (deposits, withdrawals, and current value). Unlike time-weighted return, it is affected by the timing and size of those cash flows."
              )}
            </p>
          </div>
          <div id="cumulative-return">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.otherPerformance.cumulative.title", "Cumulative Return")}
            </h3>
            <p className="text-sm text-[var(--surface-muted-color)]">
              {t(
                "metricsExplanation.sections.otherPerformance.cumulative.detail",
                "The Cumulative Return chart shows growth since the start of the selected period. The total-return line follows the holdings you actually held each day, includes dividends and interest and strips out deposits and withdrawals: the same basis as the time-weighted return. The today's-holdings line instead prices your current holdings backwards over the whole period and leaves income out, so it can differ widely from the time-weighted return when your holdings have changed. The benchmark line is the benchmark's return over the same dates."
              )}
            </p>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-2xl font-semibold">
          {t("metricsExplanation.sections.trading.title", "Trading signal terms")}
        </h2>
        <p>
          {t(
            "metricsExplanation.sections.trading.intro",
            "Terms used on the Trading page's strategy thresholds and signal table."
          )}
        </p>
        <div className="space-y-4">
          <div id="rsi">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.trading.rsi.title", "RSI (Relative Strength Index)")}
            </h3>
            <p className="text-sm text-gray-300">
              {t(
                "metricsExplanation.sections.trading.rsi.detail",
                "RSI is a momentum indicator, scored 0-100, derived from recent price changes. “RSI buy below” and “RSI sell above” are the thresholds a signal's RSI value must reach — at or below the buy threshold, at or above the sell threshold — to be considered a buy or sell candidate. “RSI lookback” is the number of days of price history used to calculate it."
              )}
            </p>
          </div>
          <div id="moving-average">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.trading.movingAverage.title", "Moving average (short / long)")}
            </h3>
            <p className="text-sm text-gray-300">
              {t(
                "metricsExplanation.sections.trading.movingAverage.detail",
                "A moving average is the average closing price over a fixed number of days. Signals compare a shorter-window average against a longer-window one; the two windows are configured separately as “Short moving average” and “Long moving average”."
              )}
            </p>
          </div>
          <div id="sharpe-ratio">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.trading.sharpe.title", "Sharpe ratio")}
            </h3>
            <p className="text-sm text-gray-300">
              {t(
                "metricsExplanation.sections.trading.sharpe.detail",
                "Here, the Sharpe ratio is the excess return over the configured risk-free rate per unit of daily volatility, annualised (× √252). “Minimum Sharpe ratio” is an optional filter threshold a signal's Sharpe ratio must meet, when that filter is enabled."
              )}
            </p>
          </div>
          <div id="debt-equity">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.trading.debtEquity.title", "Debt/equity (D/E)")}
            </h3>
            <p className="text-sm text-gray-300">
              {t(
                "metricsExplanation.sections.trading.debtEquity.detail",
                "Debt/equity divides a company's total debt by its shareholders' equity — a measure of financial leverage. “Maximum debt/equity” is an optional filter threshold, when enabled."
              )}
            </p>
          </div>
          <div id="volatility">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.trading.volatility.title", "Volatility")}
            </h3>
            <p className="text-sm text-gray-300">
              {t(
                "metricsExplanation.sections.trading.volatility.detail",
                "Here, volatility is the day-to-day (daily, not annualised) standard deviation of returns — how much the price has fluctuated from one day to the next. “Maximum volatility” is an optional filter threshold, when enabled."
              )}
            </p>
          </div>
          <div id="checks-skipped">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.trading.checksSkipped.title", "“Checks skipped”")}
            </h3>
            <p className="text-sm text-gray-300">
              {t(
                "metricsExplanation.sections.trading.checksSkipped.detail",
                "This badge appears when an optional check that needs the allotmint-pro add-on could not run, because that add-on isn't installed. “compliance” means the trade was not checked against your compliance rules at all. “fundamental_screen” means the P/E and debt/equity filters (configured above) were not applied to this buy candidate."
              )}
            </p>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-2xl font-semibold">
          {t("metricsExplanation.sections.screener.title", "Screener ratios")}
        </h2>
        <p>
          {t(
            "metricsExplanation.sections.screener.intro",
            "The Screener page filters instruments by these financial ratios."
          )}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div id="peg-ratio">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.peg.title", "PEG ratio")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.peg.detail", "P/E ratio divided by the expected earnings growth rate.")}</p>
          </div>
          <div id="pe-ratio">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.pe.title", "P/E ratio")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.pe.detail", "Share price divided by earnings per share.")}</p>
          </div>
          <div id="pb-ratio">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.pb.title", "P/B ratio")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.pb.detail", "Share price divided by book value per share. Below 1 means the market values the company at less than its net assets on paper.")}</p>
          </div>
          <div id="ps-ratio">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.ps.title", "P/S ratio")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.ps.detail", "Market capitalisation divided by trailing twelve-month revenue. Useful where earnings are negative or volatile.")}</p>
          </div>
          <div id="ev-ebitda">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.evEbitda.title", "EV/EBITDA")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.evEbitda.detail", "Enterprise value (market cap plus net debt) divided by EBITDA. Compares companies regardless of how they are financed.")}</p>
          </div>
          <div id="revenue-growth">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.revenueGrowth.title", "Revenue growth")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.revenueGrowth.detail", "Year-on-year revenue growth, as a fraction (0.1 = 10%).")}</p>
          </div>
          <div id="earnings-growth">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.earningsGrowth.title", "Earnings growth")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.earningsGrowth.detail", "Year-on-year earnings growth, as a fraction (0.1 = 10%).")}</p>
          </div>
          <div id="lt-debt-equity">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.ltDe.title", "LT D/E ratio")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.ltDe.detail", "Long-term debt divided by shareholders' equity.")}</p>
          </div>
          <div id="interest-coverage">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.interestCoverage.title", "Interest coverage")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.interestCoverage.detail", "Operating earnings (EBIT) divided by interest expense — how many times over a company could pay its interest from its earnings.")}</p>
          </div>
          <div id="altman-z">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.altmanZ.title", "Altman Z-score")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.altmanZ.detail", "Original public-company Altman Z: a weighted mix of working capital, retained earnings, EBIT and sales to total assets, plus market cap to total liabilities. Below 1.8 is the distress zone, 1.8-3.0 grey, above 3.0 safe. Not meaningful for banks, insurers or property companies.")}</p>
          </div>
          <div id="net-debt-to-ebitda">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.netDebtToEbitda.title", "Net debt / EBITDA")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.netDebtToEbitda.detail", "Total debt minus cash, divided by trailing EBITDA — roughly how many years of operating earnings it would take to repay net debt. Blank when EBITDA is not positive.")}</p>
          </div>
          <div id="current-ratio">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.currentRatio.title", "Current ratio")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.currentRatio.detail", "Current assets divided by current liabilities.")}</p>
          </div>
          <div id="quick-ratio">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.quickRatio.title", "Quick ratio")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.quickRatio.detail", "Liquid assets, excluding inventory, divided by current liabilities.")}</p>
          </div>
          <div id="free-cash-flow">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.fcf.title", "FCF (Free cash flow)")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.fcf.detail", "Cash generated from operations minus capital expenditure.")}</p>
          </div>
          <div id="eps">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.eps.title", "EPS (Earnings per share)")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.eps.detail", "Net income divided by the number of shares outstanding.")}</p>
          </div>
          <div id="gross-margin">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.grossMargin.title", "Gross margin")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.grossMargin.detail", "Gross profit divided by revenue.")}</p>
          </div>
          <div id="operating-margin">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.operatingMargin.title", "Operating margin")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.operatingMargin.detail", "Operating income divided by revenue.")}</p>
          </div>
          <div id="net-margin">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.netMargin.title", "Net margin")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.netMargin.detail", "Net income divided by revenue.")}</p>
          </div>
          <div id="ebitda-margin">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.ebitdaMargin.title", "EBITDA margin")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.ebitdaMargin.detail", "EBITDA (earnings before interest, tax, depreciation and amortisation) divided by revenue.")}</p>
          </div>
          <div id="roa">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.roa.title", "ROA (Return on assets)")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.roa.detail", "Net income divided by total assets.")}</p>
          </div>
          <div id="roe">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.roe.title", "ROE (Return on equity)")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.roe.detail", "Net income divided by shareholders' equity.")}</p>
          </div>
          <div id="roi">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.roi.title", "ROI (Return on investment)")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.roi.detail", "The gain from an investment divided by its cost.")}</p>
          </div>
          <div id="dividend-yield">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.dividendYield.title", "Dividend yield")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.dividendYield.detail", "Annual dividend per share divided by share price.")}</p>
          </div>
          <div id="dividend-payout-ratio">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.dividendPayoutRatio.title", "Dividend payout ratio")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.dividendPayoutRatio.detail", "Dividends paid divided by net income.")}</p>
          </div>
          <div id="beta">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.beta.title", "Beta")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.beta.detail", "A measure of how sensitive a stock's price is to overall market movements.")}</p>
          </div>
          <div id="shares-outstanding">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.sharesOutstanding.title", "Shares outstanding")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.sharesOutstanding.detail", "The total number of a company's shares currently held by all shareholders.")}</p>
          </div>
          <div id="float-shares">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.floatShares.title", "Float shares")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.floatShares.detail", "Shares outstanding that are freely tradable, excluding closely held or restricted shares.")}</p>
          </div>
          <div id="market-cap">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.marketCap.title", "Market cap")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.marketCap.detail", "Share price multiplied by shares outstanding.")}</p>
          </div>
          <div id="week-52-high">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.high52w.title", "52-week high")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.high52w.detail", "The highest trading price over the past 52 weeks.")}</p>
          </div>
          <div id="week-52-low">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.low52w.title", "52-week low")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.low52w.detail", "The lowest trading price over the past 52 weeks.")}</p>
          </div>
          <div id="avg-volume">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.avgVolume.title", "Average volume")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.avgVolume.detail", "The average number of shares traded per day over a recent period.")}</p>
          </div>
          <div id="screener-risk-return" className="sm:col-span-2">
            <h3 className="font-semibold">{t("metricsExplanation.sections.screener.riskReturn.title", "Risk and return (Screener)")}</h3>
            <p className="text-sm text-gray-300">{t("metricsExplanation.sections.screener.riskReturn.detail")}</p>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-2xl font-semibold">
          {t("metricsExplanation.sections.movers.title", "Movers signal")}
        </h2>
        <div id="buy-sell-signal">
          <div>
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.movers.signal.title", "Buy / Sell signal")}
            </h3>
            <p className="text-sm text-gray-300">
              {t(
                "metricsExplanation.sections.movers.signal.detail",
                "Shows whether the latest signal generated for that instrument, using the same strategy thresholds as the Trading page, was a buy or sell candidate."
              )}
            </p>
          </div>
        </div>
      </section>

      <section className="space-y-4" id={PLOT_GUIDE_ANCHOR}>
        <h2 className="text-2xl font-semibold">
          {t("metricsExplanation.sections.plot.title", "Plot garden terms")}
        </h2>
        <p>
          {t(
            "metricsExplanation.sections.plot.intro",
            "Plot is a garden-themed view of the same real portfolio data the classic screens show: nothing in it is invented and nothing in it places a trade. You can switch back to the classic view at any time. Every term below names the real figure it stands for."
          )}
        </p>
        <div className="space-y-4">
          <div id="beds">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.plot.beds.title", "Beds")}
            </h3>
            <p className="text-sm text-gray-300">
              {t(
                "metricsExplanation.sections.plot.beds.detail",
                "Each investment account is shown as a bed. Every holding within that account is a crop planted in it."
              )}
            </p>
          </div>
          <div id="growth-stages">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.plot.growthStages.title", "Growth stages (Sown → Sprouting → Leafing → Budding → Flowering → Fruiting → Established)")}
            </h3>
            <p className="text-sm text-gray-300">
              {t(
                "metricsExplanation.sections.plot.growthStages.detail",
                "A crop's growth stage is how long that holding has been held. Like a real plant it only moves forward while you keep it — a fall in price never sends it back to Sown. When the purchase date is unknown the stage is \"Age unknown\"."
              )}
            </p>
            <ul className="mt-2 grid list-none gap-x-6 gap-y-1 text-sm text-gray-300 sm:grid-cols-2">
              <li id="sown">{t("metricsExplanation.sections.plot.growthStages.sown", "Sown: held for under 30 days")}</li>
              <li id="sprouting">{t("metricsExplanation.sections.plot.growthStages.sprouting", "Sprouting: 30 days to 3 months")}</li>
              <li id="leafing">{t("metricsExplanation.sections.plot.growthStages.leafing", "Leafing: 3 to 6 months")}</li>
              <li id="budding">{t("metricsExplanation.sections.plot.growthStages.budding", "Budding: 6 months to 1 year")}</li>
              <li id="flowering">{t("metricsExplanation.sections.plot.growthStages.flowering", "Flowering: 1 to 2 years")}</li>
              <li id="fruiting">{t("metricsExplanation.sections.plot.growthStages.fruiting", "Fruiting: 2 to 5 years")}</li>
              <li id="established">{t("metricsExplanation.sections.plot.growthStages.established", "Established: 5 years or more")}</li>
            </ul>
          </div>
          <div id="condition">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.plot.condition.title", "Condition (Wilting → Struggling → Healthy → Thriving)")}
            </h3>
            <p className="text-sm text-gray-300">
              {t(
                "metricsExplanation.sections.plot.condition.detail",
                "A crop's condition is that holding's total gain or loss as a percentage of what was paid for it. Unlike the growth stage it can get better or worse, and it sets the crop's colour. When the cost is unknown the condition is unknown."
              )}
            </p>
            <ul className="mt-2 grid list-none gap-x-6 gap-y-1 text-sm text-gray-300 sm:grid-cols-2">
              <li id="wilting">{t("metricsExplanation.sections.plot.condition.wilting", "Wilting: down 20% or more")}</li>
              <li id="struggling">{t("metricsExplanation.sections.plot.condition.struggling", "Struggling: down, but by less than 20%")}</li>
              <li id="healthy">{t("metricsExplanation.sections.plot.condition.healthy", "Healthy: up by 0% to under 20%")}</li>
              <li id="thriving">{t("metricsExplanation.sections.plot.condition.thriving", "Thriving: up 20% or more")}</li>
            </ul>
          </div>
          <div id="propagator">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.plot.propagator.title", "Holding period")}
            </h3>
            <p className="text-sm text-gray-300">
              {t(
                "metricsExplanation.sections.plot.propagator.detail",
                "Lists crops still inside their minimum holding period — the configured number of days a holding must be held before it becomes eligible to sell — counting down to the date each one clears it."
              )}
            </p>
          </div>
          <div id="water">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.plot.water.title", "Water")}
            </h3>
            <p className="text-sm text-gray-300">
              {t("metricsExplanation.sections.plot.water.detail", "The number of trades left this month against the account's configured monthly trade limit.")}
            </p>
          </div>
          <div id="feed">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.plot.feed.title", "Feed")}
            </h3>
            <p className="text-sm text-gray-300">
              {t("metricsExplanation.sections.plot.feed.detail", "The remaining tax-allowance headroom for the current period.")}
            </p>
          </div>
          <div id="sunlight">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.plot.sunlight.title", "Sunlight")}
            </h3>
            <p className="text-sm text-gray-300">
              {t("metricsExplanation.sections.plot.sunlight.detail", "The share of crops priced from fresh (not stale) market data today.")}
            </p>
          </div>
          <div id="grower-level">
            <h3 className="text-lg font-semibold">
              {t("metricsExplanation.sections.plot.growerLevel.title", "Grower level and XP")}
            </h3>
            <p className="text-sm text-gray-300">
              {t("metricsExplanation.sections.plot.growerLevel.detail", "Earned by completing daily chores. Reaching level L takes 25 × L × (L − 1) XP in total, so early levels come quickly and later ones stretch out.")}
            </p>
          </div>
          {/* The rest of Plot's vocabulary (#7210), from the same list the
              in-app InfoTips read, so the two cannot drift apart. */}
          {PLOT_GLOSSARY.map((entry) => (
            <div id={entry.id} key={entry.id}>
              <h3 className="text-lg font-semibold">
                {t(`metricsExplanation.sections.plot.${entry.key}.title`, entry.title)}
              </h3>
              <p className="text-sm text-gray-300">
                {t(`metricsExplanation.sections.plot.${entry.key}.detail`, entry.detail)}
              </p>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-4" id={TECHNICALS_GLOSSARY_ANCHOR}>
        <h2 className="text-2xl font-semibold">
          {t("metricsExplanation.sections.technicals.title", "Technical analysis")}
        </h2>
        <p>
          {t(
            "metricsExplanation.sections.technicals.intro",
            "Terms on an instrument's Technicals tab. They are worked out from past daily closing prices and describe what the price has done; they do not predict what it will do, and they are not buy or sell recommendations."
          )}
        </p>
        <div className="space-y-4">
          {TECHNICALS_GLOSSARY.map((entry) => (
            <div id={entry.id} key={entry.id}>
              <h3 className="text-lg font-semibold">
                {t(`metricsExplanation.sections.technicals.${entry.key}.title`, entry.title)}
              </h3>
              <p className="text-sm text-gray-300">
                {t(`metricsExplanation.sections.technicals.${entry.key}.detail`, entry.detail)}
              </p>
            </div>
          ))}
        </div>
      </section>

      {!retirementFirst && retirementTerms}

      <section className="space-y-2">
        <h2 className="text-2xl font-semibold">
          {t("metricsExplanation.dataHeading")}
        </h2>
        <p>{t("metricsExplanation.dataBody")}</p>
        <p className="text-sm text-gray-400">
          {t("metricsExplanation.disclaimer")}
        </p>
      </section>
    </div>
  );
}

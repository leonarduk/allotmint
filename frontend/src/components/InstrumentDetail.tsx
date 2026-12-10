import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { getInstrumentDetail, getInstrumentIntraday, getTransactions } from "../api";
import { money, percent, quotedPrice } from "../lib/money";
import { translateInstrumentType } from "../lib/instrumentType";
import { isIndexSymbol } from "../lib/researchSymbol";
import { formatIndexLevel } from "./market/chartFormat";
import {
  COST_BASIS_BOOK_SUSPECT,
  isCostBasisEstimate,
  isCostBasisUnreliable,
} from "../lib/costBasis";
import { CostEstimateMark } from "./CostEstimateMark";
import tableStyles from "../styles/table.module.css";
import i18n from "../i18n";
import { formatDateISO } from "../lib/date";
import { useConfig } from "../ConfigContext";
import { useReportingCurrency, type ReportingCurrency } from "../hooks/useReportingCurrency";
import type { InstrumentPosition, TradingSignal, Transaction } from "../types";
import { RelativeViewToggle } from "./RelativeViewToggle";
import { WorkspaceTabsInlineToggle } from "./WorkspaceTabsInlineToggle";
import { CompareSeriesPanel } from "./CompareSeriesPanel";
import { FxReturnSplitPanel } from "./FxReturnSplitPanel";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import ChartSkeleton from "./skeletons/ChartSkeleton";
import TableRowsSkeleton from "./skeletons/TableRowsSkeleton";
import TextSkeleton from "./skeletons/TextSkeleton";
import {
  canExpandDrawer,
  expandedDrawerWidth,
  MIN_DRAWER_WIDTH,
} from "./instrumentDetailDrawer";
import { useInstrumentDetailDrawer } from "./useInstrumentDetailDrawer";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  ReferenceLine,
  XAxis,
  YAxis,
  Tooltip,
  DefaultTooltipContent,
  type TooltipContentProps,
} from "recharts";
import {
  BUY_MARKER_COLOR,
  SELL_MARKER_COLOR,
  capMarkers,
  collectTradeMarkers,
  type TradeMarker,
} from "./instrumentTradeMarkers";
import { AccountLink } from "./AccountLink";

type Variant = "drawer" | "standalone";

type Props = {
  ticker: string;
  name: string;
  currency?: string;
  instrument_type?: string | null;
  sector?: string | null;
  signal?: TradingSignal;
  onClose?: () => void;
  variant?: Variant;
  hidePositions?: boolean;
  initialHistoryDays?: number;
  onHistoryRangeChange?: (days: number) => void;
  resolveOwnerName?: (owner: string) => string;
  /**
   * Tickers overlaid on the chart.  Pass both to own the list (e.g. keep it in
   * the URL); omit them and the chart keeps its own, cleared per ticker.
   */
  compareTickers?: string[];
  onCompareTickersChange?: (tickers: string[]) => void;
};

type Price = {
  date: string;
  close_gbp: number | null | undefined;
  close?: number | null | undefined;
  close_usd?: number | null | undefined;
};

type Position = InstrumentPosition & {
  market_value_gbp?: number | null | undefined;
  unrealised_gain_gbp?: number | null | undefined;
  gain_pct?: number | null | undefined;
};

type PositionsTableProps = {
  positions: Position[];
  loading: boolean;
  positiveColor?: string;
  negativeColor?: string;
  linkColor?: string;
  mutedColor?: string;
  resolveOwnerName?: (owner: string) => string;
};

// ───────────────── helpers ─────────────────
const toNum = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? v : NaN;

const fixed = (v: unknown, dp = 2): string => {
  const n = toNum(v);
  return Number.isFinite(n)
    ? new Intl.NumberFormat(i18n.language, {
        minimumFractionDigits: dp,
        maximumFractionDigits: dp,
      }).format(n)
    : "—";
};

const normaliseCurrency = (value: string | null | undefined): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toUpperCase();
  if (!trimmed) return undefined;
  return /^[A-Z]{3,5}$/.test(trimmed) ? trimmed : undefined;
};

/**
 * Default chart tooltip, with any trades on the hovered date appended.
 *
 * Reference lines have no hover target of their own, so trade details are
 * surfaced through the tooltip of the date they sit on.  The default content is
 * reused rather than reimplemented so the tooltip looks unchanged when the
 * hovered date has no trades.
 */
export function TradeTooltipContent({
  markers,
  ...props
}: TooltipContentProps & { markers: TradeMarker[] }) {
  const { t } = useTranslation();
  const hovered = markers.filter((m) => m.date === props.label);

  return (
    <>
      <DefaultTooltipContent {...props} />
      {hovered.length > 0 && (
        <div style={{ padding: "0 10px 6px", color: "#000" }}>
          {hovered.map((marker) => (
            <div
              key={marker.key}
              style={{
                fontSize: "0.75rem",
                color:
                  marker.side === "buy" ? BUY_MARKER_COLOR : SELL_MARKER_COLOR,
              }}
            >
              {t(`instrumentDetail.tradeSide.${marker.side}`)} ·{" "}
              {marker.tradeDate} ·{" "}
              {Number.isFinite(toNum(marker.units)) ? fixed(marker.units) : "—"}{" "}
              {t("instrumentDetail.tradeUnits")}
              {Number.isFinite(toNum(marker.price))
                ? ` @ ${fixed(marker.price)}`
                : ""}{" "}
              · {marker.owner} / {marker.account}
            </div>
          ))}
        </div>
      )}
    </>
  );
}


/** Columns of the positions table; `absolute` ones are hidden in relative view. */
const POSITION_COLUMNS = [
  { key: "account", absolute: false, align: "left" },
  { key: "units", absolute: true, align: "right" },
  { key: "avgCost", absolute: true, align: "right" },
  { key: "cost", absolute: true, align: "right" },
  { key: "price", absolute: true, align: "right" },
  { key: "market", absolute: true, align: "right" },
  { key: "gain", absolute: true, align: "right" },
  { key: "gainPct", absolute: false, align: "right" },
  { key: "income", absolute: true, align: "right" },
  { key: "totalReturn", absolute: true, align: "right" },
  { key: "totalReturnPct", absolute: false, align: "right" },
  { key: "weightPct", absolute: false, align: "right" },
  { key: "acquired", absolute: false, align: "left" },
  { key: "daysHeld", absolute: false, align: "right" },
] as const;

type PositionColumnKey = (typeof POSITION_COLUMNS)[number]["key"];

const positionGain = (pos: Position): number | null | undefined =>
  pos.gain_gbp !== undefined ? pos.gain_gbp : pos.unrealised_gain_gbp;

const isPositionCostUnknown = (pos: Position): boolean =>
  isCostBasisUnreliable(pos.cost_basis_source);

type PositionTotals = {
  units: number;
  market: number;
  cost: number | null;
  avgCost: number | null;
  gain: number | null;
  gainPct: number | null;
  income: number | null;
  incomeEstimated: boolean;
  totalReturn: number | null;
  weightPct: number | null;
  costUnknown: boolean;
  /** Positions whose cost is an estimate (#10095); the totals are marked when above 0. */
  estimatedCount: number;
};

const sumFinite = (values: unknown[]): number =>
  values.reduce<number>((acc, v) => {
    const n = toNum(v);
    return Number.isFinite(n) ? acc + n : acc;
  }, 0);

/**
 * Aggregate several positions of one instrument. Cost and gain are only summed
 * when every position has a reliable figure, so one unknown cost never turns
 * the total into a confident (and wrong) number (#8283/#8471). Weight is a
 * share of each owner's own portfolio, so it is only summed for a single owner.
 */
function totalPositions(positions: Position[]): PositionTotals {
  const units = sumFinite(positions.map((p) => p.units));
  const market = sumFinite(positions.map((p) => p.market_value_gbp));
  const costUnknown = positions.some(
    (p) => isPositionCostUnknown(p) || !Number.isFinite(toNum(p.cost_basis_gbp)),
  );
  const gainKnown = positions.every((p) => Number.isFinite(toNum(positionGain(p))));
  const cost = costUnknown ? null : sumFinite(positions.map((p) => p.cost_basis_gbp));
  const gain = costUnknown || !gainKnown ? null : sumFinite(positions.map(positionGain));
  const incomeKnown = positions.every((p) => Number.isFinite(toNum(p.income_gbp)));
  const totalReturnKnown = positions.every((p) => Number.isFinite(toNum(p.total_return_gbp)));
  const owners = new Set(positions.map((p) => p.owner));
  const weightKnown = positions.every((p) => Number.isFinite(toNum(p.weight_pct)));
  return {
    units,
    market,
    cost,
    avgCost: cost != null && units ? cost / units : null,
    gain,
    gainPct: gain != null && cost ? (gain / cost) * 100 : null,
    income: incomeKnown ? sumFinite(positions.map((p) => p.income_gbp)) : null,
    incomeEstimated: positions.some((p) => p.income_estimated),
    totalReturn: totalReturnKnown ? sumFinite(positions.map((p) => p.total_return_gbp)) : null,
    weightPct:
      owners.size === 1 && weightKnown
        ? sumFinite(positions.map((p) => p.weight_pct))
        : null,
    costUnknown,
    estimatedCount: positions.filter((p) => isCostBasisEstimate(p.cost_basis_source)).length,
  };
}

/**
 * Shown instead of a cost/gain figure when the cost basis is a guess (#7220)
 * or an implausible booked cost (#8472), so it is never read as a real £0.00.
 */
function CostNotAvailable({
  source,
  title,
}: {
  source?: string | null;
  title?: string;
}) {
  const { t } = useTranslation();
  const tooltip =
    title ??
    (source === COST_BASIS_BOOK_SUSPECT
      ? t("holdingsTable.bookCostSuspect")
      : t("holdingsTable.gainNotAvailable"));
  return (
    <span className={tableStyles.notApplicable} title={tooltip}>
      {t("holdingsTable.notApplicable")}
    </span>
  );
}

function NotRecorded({ title }: { title: string }) {
  const { t } = useTranslation();
  return (
    <span className={tableStyles.notApplicable} title={title}>
      {t("holdingsTable.notApplicable")}
    </span>
  );
}

/** Income figure, marked when it is estimated from dividend history (#10351). */
function IncomeAmount({ text, estimated }: { text: string; estimated: boolean }) {
  const { t } = useTranslation();
  if (!estimated) return <>{text}</>;
  return (
    <span title={t("instrumentDetail.incomeEstimated")} data-testid="income-estimated">
      ~{text}
    </span>
  );
}

const cellClass = (align: "left" | "right") =>
  align === "right" ? `${tableStyles.cell} ${tableStyles.right}` : tableStyles.cell;

type CellRenderers = Record<PositionColumnKey, () => ReactNode>;

function usePositionCells(
  colorForValue: (v: unknown) => string,
  reporting: ReportingCurrency,
) {
  const { t } = useTranslation();
  // Position figures are GBP by contract (the backend reads *_gbp fields from
  // the dashboard's enriched holding rows); shown in the reporting currency (#9805).
  const gbp = (v: number | null | undefined) => reporting.format(v);

  const rowCells = (pos: Position, account: ReactNode): CellRenderers => {
    const costUnknown = isPositionCostUnknown(pos);
    const unknown = () => <CostNotAvailable source={pos.cost_basis_source} />;
    // Marks every figure resting on an estimated cost (#10095).
    const mark = (
      <CostEstimateMark source={pos.cost_basis_source} date={pos.cost_basis_estimate_date} />
    );
    const gain = positionGain(pos);
    return {
      account: () => account,
      units: () => fixed(pos.units, 4),
      avgCost: () => (costUnknown ? unknown() : <>{gbp(pos.avg_cost_gbp)}{mark}</>),
      cost: () => (costUnknown ? unknown() : <>{gbp(pos.cost_basis_gbp)}{mark}</>),
      price: () => gbp(pos.current_price_gbp),
      market: () => gbp(pos.market_value_gbp),
      gain: () =>
        costUnknown ? (
          unknown()
        ) : (
          <>
            <span style={{ color: colorForValue(gain) }}>{gbp(gain)}</span>
            {mark}
          </>
        ),
      gainPct: () =>
        costUnknown ? (
          unknown()
        ) : (
          <>
            <span style={{ color: colorForValue(pos.gain_pct) }}>{percent(pos.gain_pct, 1)}</span>
            {mark}
          </>
        ),
      income: () => (
        <IncomeAmount text={gbp(pos.income_gbp)} estimated={Boolean(pos.income_estimated)} />
      ),
      totalReturn: () =>
        costUnknown ? (
          unknown()
        ) : (
          <>
            <span style={{ color: colorForValue(pos.total_return_gbp) }}>
              {gbp(pos.total_return_gbp)}
            </span>
            {mark}
          </>
        ),
      totalReturnPct: () =>
        costUnknown ? (
          unknown()
        ) : (
          <>
            <span style={{ color: colorForValue(pos.total_return_pct) }}>
              {percent(pos.total_return_pct, 1)}
            </span>
            {mark}
          </>
        ),
      weightPct: () => percent(pos.weight_pct, 1),
      acquired: () =>
        pos.acquired_date && !isNaN(Date.parse(pos.acquired_date)) ? (
          formatDateISO(new Date(pos.acquired_date))
        ) : (
          <NotRecorded title={t("holdingsTable.acquiredNotAvailable")} />
        ),
      daysHeld: () =>
        pos.days_held ?? <NotRecorded title={t("holdingsTable.daysHeldNotAvailable")} />,
    };
  };

  const totalCells = (totals: PositionTotals): CellRenderers => {
    const incomplete = () => (
      <CostNotAvailable title={t("instrumentDetail.totalCostIncomplete")} />
    );
    const mark = <CostEstimateMark count={totals.estimatedCount} />;
    return {
      account: () => <strong>{t("instrumentDetail.total")}</strong>,
      units: () => fixed(totals.units, 4),
      avgCost: () => (totals.costUnknown ? incomplete() : <>{gbp(totals.avgCost)}{mark}</>),
      cost: () => (totals.costUnknown ? incomplete() : <>{gbp(totals.cost)}{mark}</>),
      price: () => "",
      market: () => gbp(totals.market),
      gain: () =>
        totals.costUnknown ? (
          incomplete()
        ) : (
          <>
            <span style={{ color: colorForValue(totals.gain) }}>{gbp(totals.gain)}</span>
            {mark}
          </>
        ),
      gainPct: () =>
        totals.costUnknown ? (
          incomplete()
        ) : (
          <>
            <span style={{ color: colorForValue(totals.gainPct) }}>
              {percent(totals.gainPct, 1)}
            </span>
            {mark}
          </>
        ),
      income: () => <IncomeAmount text={gbp(totals.income)} estimated={totals.incomeEstimated} />,
      totalReturn: () =>
        totals.costUnknown ? (
          incomplete()
        ) : (
          <>
            <span style={{ color: colorForValue(totals.totalReturn) }}>{gbp(totals.totalReturn)}</span>
            {mark}
          </>
        ),
      // A percentage needs every position's total invested cost, which the
      // positions don't carry; summing per-position percentages would be wrong.
      totalReturnPct: () => "",
      weightPct: () => percent(totals.weightPct, 1),
      acquired: () => "",
      daysHeld: () => "",
    };
  };

  return { rowCells, totalCells };
}

export function InstrumentPositionsTable({
  positions,
  loading,
  positiveColor = "lightgreen",
  negativeColor = "red",
  linkColor = "#00d8ff",
  mutedColor = "#888",
  resolveOwnerName,
}: PositionsTableProps) {
  const { t } = useTranslation();
  const { relativeViewEnabled } = useConfig();
  const reporting = useReportingCurrency();
  const colorForValue = (value: unknown) => {
    const n = toNum(value);
    if (!Number.isFinite(n) || n === 0) {
      return mutedColor;
    }

    return n > 0 ? positiveColor : negativeColor;
  };
  const { rowCells, totalCells } = usePositionCells(colorForValue, reporting);
  const columns = POSITION_COLUMNS.filter((c) => !relativeViewEnabled || !c.absolute);

  const renderCells = (cells: CellRenderers) =>
    columns.map((c) => (
      <td key={c.key} className={cellClass(c.align)}>
        {cells[c.key]()}
      </td>
    ));

  const accountLink = (pos: Position) => (
    <>
      <Link
        to={`/portfolio/${encodeURIComponent(pos.owner ?? "")}`}
        style={{ color: linkColor, textDecoration: "none" }}
      >
        {resolveOwnerName ? resolveOwnerName(pos.owner) : pos.owner}
      </Link>
      {" – "}
      <AccountLink owner={pos.owner} account={pos.account}>
        {pos.account}
      </AccountLink>
    </>
  );

  return (
    <div style={{ overflowX: "auto", marginBottom: "1rem" }}>
      <table className={tableStyles.table} style={{ fontSize: "0.85rem" }}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={cellClass(c.align)}>
                {t(`instrumentDetail.columns.${c.key}`, { symbol: reporting.symbol })}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <TableRowsSkeleton
              rows={3}
              colSpan={columns.length}
              label={t("app.loading")}
              cellClassName={`${tableStyles.cell} ${tableStyles.center}`}
            />
          ) : positions.length ? (
            positions.map((pos, i) => (
              <tr key={`${pos.owner}-${pos.account}-${i}`}>
                {renderCells(rowCells(pos, accountLink(pos)))}
              </tr>
            ))
          ) : (
            <tr>
              <td
                colSpan={columns.length}
                className={`${tableStyles.cell} ${tableStyles.center}`}
                style={{ color: mutedColor }}
              >
                {t("instrumentDetail.noPositions")}
              </td>
            </tr>
          )}
        </tbody>
        {!loading && positions.length > 1 && (
          <tfoot>
            <tr data-testid="positions-total-row">
              {renderCells(totalCells(totalPositions(positions)))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

export function InstrumentDetail({
  ticker,
  name,
  currency: currencyProp,
  instrument_type, // ← comes from props now
  sector,
  signal,
  onClose,
  variant = "drawer",
  hidePositions = false,
  initialHistoryDays,
  onHistoryRangeChange,
  resolveOwnerName,
  compareTickers: compareTickersProp,
  onCompareTickersChange,
}: Props) {
  const { t } = useTranslation();
  const {
    width: drawerWidth,
    viewportWidth,
    handlePointerDown: handleResizePointerDown,
    handlePointerMove: handleResizePointerMove,
    handlePointerUp: handleResizePointerUp,
    handleKeyDown: handleResizeKeyDown,
    toggleExpanded,
  } = useInstrumentDetailDrawer(variant === "drawer");
  const palette = useMemo(
    () => ({
      background: variant === "drawer" ? "#111" : "transparent",
      text: variant === "drawer" ? "#eee" : "inherit",
      muted: variant === "drawer" ? "#aaa" : "#555",
      link: variant === "drawer" ? "#00d8ff" : "#1a73e8",
      positive: variant === "drawer" ? "lightgreen" : "#137333",
      negative: variant === "drawer" ? "red" : "#b3261e",
      accentBorder: variant === "drawer" ? "#222" : "#ddd",
    }),
    [variant],
  );
  const containerStyle = useMemo(
    () =>
      variant === "drawer"
        ? {
            position: "fixed" as const,
            top: 0,
            right: 0,
            bottom: 0,
            width: `${drawerWidth}px`,
            maxWidth: "100vw",
            background: palette.background,
            color: palette.text,
            padding: "1rem",
            overflowY: "auto" as const,
            boxShadow: "-4px 0 8px rgba(0,0,0,0.5)",
            zIndex: 1000,
          }
        : {
            position: "relative" as const,
            width: "100%",
            maxWidth: "100%",
            background: palette.background,
            color: palette.text === "inherit" ? undefined : palette.text,
            padding: 0,
          },
    [drawerWidth, palette.background, palette.text, variant],
  );
  const [data, setData] = useState<{
    prices: Price[];
    positions: Position[];
    currency?: string | null;
    ongoing_charge_pct?: number | null;
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [currencyFromData, setCurrencyFromData] = useState<string | null>(null);
  const [showBollinger, setShowBollinger] = useState(false);
  const [showTrades, setShowTrades] = useState(false);
  const [trades, setTrades] = useState<Transaction[]>([]);
  const [showMA20, setShowMA20] = useState(false);
  const [showMA50, setShowMA50] = useState(false);
  const [showMA200, setShowMA200] = useState(false);
  const resolvedInitialDays = initialHistoryDays ?? 365;
  const [showRSI, setShowRSI] = useState(false);
  const [days, setDays] = useState<number>(resolvedInitialDays);
  const [priceMode, setPriceMode] = useState<"close" | "intraday">("close");
  const [intradayPrices, setIntradayPrices] = useState<{ timestamp: string; close: number }[]>([]);
  const [intradayLoading, setIntradayLoading] = useState(false);
  const [intradayError, setIntradayError] = useState<string | null>(null);
  const [intradaySupported, setIntradaySupported] = useState(true);
  const [ownCompareTickers, setOwnCompareTickers] = useState<string[]>([]);
  const compareTickers = compareTickersProp ?? ownCompareTickers;
  const setCompareTickers = onCompareTickersChange ?? setOwnCompareTickers;

  // Only the response for the current [ticker, days] may land: switching range
  // while an earlier request is in flight (e.g. Max then 10Y) must not let the
  // slower stale response overwrite the selected range (#10023).
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setData(null);
    setErr(null);
    setCurrencyFromData(null);
    getInstrumentDetail(ticker, days, controller.signal)
      .then((d) => {
        if (controller.signal.aborted) return;
        const detail = d as {
          prices: Price[];
          positions: Position[];
          currency?: string | null;
          ongoing_charge_pct?: number | null;
        };
        setData(detail);
        setCurrencyFromData(detail.currency ?? null);
      })
      .catch((e: Error) => {
        if (!controller.signal.aborted) setErr(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [ticker, days]);

  useEffect(() => {
    setDays(resolvedInitialDays);
  }, [ticker, resolvedInitialDays]);

  useEffect(() => {
    onHistoryRangeChange?.(days);
  }, [days, onHistoryRangeChange]);

  useEffect(() => {
    setPriceMode("close");
    setIntradayPrices([]);
    setIntradaySupported(true);
    setIntradayError(null);
  }, [ticker]);

  useEffect(() => {
    if (priceMode !== "intraday") return;
    let active = true;
    setIntradayLoading(true);
    setIntradayError(null);
    getInstrumentIntraday(ticker)
      .then((res) => {
        if (!active) return;
        if (!res.prices?.length) {
          throw new Error("no data");
        }
        setIntradayPrices(res.prices);
      })
      .catch((e: Error) => {
        if (!active) return;
        setIntradayError(e.message);
        setIntradaySupported(false);
        setPriceMode("close");
      })
      .finally(() => {
        if (active) setIntradayLoading(false);
      });
    return () => {
      active = false;
    };
  }, [ticker, priceMode]);

  // Trades are fetched lazily: the overlay is off by default, so most viewers of
  // this panel never pay for the request.  No owner/account filter is applied —
  // the instrument may be held by several of them, and a fully exited position
  // has trades worth showing but no rows in `positions` to discover them from.
  // The server filters to this instrument (suffix-insensitively, matching
  // `matchesTicker`) but not by date: `snapToChartDate` already drops trades
  // outside the charted range, so changing the range needs no refetch (#7791).
  useEffect(() => {
    if (!showTrades) return;
    let active = true;
    getTransactions({ ticker, ticker_match: "base" })
      .then((rows) => {
        if (active) setTrades(rows);
      })
      .catch(() => {
        // A failed lookup leaves the price line intact and the overlay empty;
        // it is not worth failing the whole panel over.
        if (active) setTrades([]);
      });
    return () => {
      active = false;
    };
  }, [showTrades, ticker]);

  useEffect(() => {
    setShowTrades(false);
    setTrades([]);
    setOwnCompareTickers([]);
  }, [ticker]);

  const displayCurrency = currencyProp ?? currencyFromData ?? "?";
  // The GBP closes are the reporting series; converting them to the base
  // currency is a later phase of #9766, so this stays GBP (#9768).
  const reportingCurrency = normaliseCurrency("GBP");
  const instrumentCurrency = normaliseCurrency(displayCurrency);

  const [tickerBase, exch = "L"] = ticker.split(".", 2);
  const editLink = `/timeseries?ticker=${encodeURIComponent(tickerBase)}&exchange=${encodeURIComponent(exch)}`;

  const shouldUseNativeClose =
    instrumentCurrency != null &&
    reportingCurrency != null &&
    instrumentCurrency !== reportingCurrency;
  // An index is quoted in points, not money, and has no stored timeseries,
  // charges, trades or FX split to show (#11942).
  const isIndex = isIndexSymbol(ticker);
  const formatDisplayAmount = (amount: number | null | undefined, currency: string) => {
    if (isIndex) {
      return typeof amount === "number" && Number.isFinite(amount) ? formatIndexLevel(amount) : "—";
    }
    const normalized = normaliseCurrency(currency);
    if (normalized != null && normalized === reportingCurrency) {
      return money(amount, normalized);
    }
    return quotedPrice(amount, normalized ?? currency);
  };
  const rawPrices = (data?.prices ?? [])
    .map((p) => {
      const nativeClose = toNum(p.close);
      const reportingClose = toNum(p.close_gbp ?? p.close_usd);
      // Prefer the native close only when we actually have one; otherwise fall
      // back to the reporting-currency close (close_gbp / close_usd).  This
      // keeps instruments whose `close` field is absent but which do provide a
      // converted price rendering correctly.
      const useNative = shouldUseNativeClose && Number.isFinite(nativeClose);
      const close = useNative
        ? nativeClose
        : Number.isFinite(reportingClose)
          ? reportingClose
          : nativeClose;
      const currency = useNative
        ? instrumentCurrency ?? ""
        : reportingCurrency ?? instrumentCurrency ?? "";
      return { date: p.date, close, currency };
    })
    .filter((p) => Number.isFinite(p.close));

  const withChanges = rawPrices.map((p, i) => {
    const prev = rawPrices[i - 1];
    const change = prev ? p.close - prev.close : NaN;
    const change_pct = prev ? (change / prev.close) * 100 : NaN;
    return { ...p, change, change_pct };
  });

  const prices = withChanges.map((p, i, arr) => {
    const slice20 = arr.slice(Math.max(0, i - 19), i + 1);
    const mean20 =
      slice20.reduce((sum, s) => sum + s.close, 0) / slice20.length;
    const variance =
      slice20.reduce((sum, s) => Math.pow(s.close - mean20, 2) + sum, 0) /
      slice20.length;
    const stdDev = Math.sqrt(variance);
    const has20 = slice20.length === 20;

    const slice50 = arr.slice(Math.max(0, i - 49), i + 1);
    const mean50 =
      slice50.reduce((sum, s) => sum + s.close, 0) / slice50.length;
    const has50 = slice50.length === 50;

    const slice200 = arr.slice(Math.max(0, i - 199), i + 1);
    const mean200 =
      slice200.reduce((sum, s) => sum + s.close, 0) / slice200.length;
    const has200 = slice200.length === 200;

    const rsiSlice = arr.slice(Math.max(0, i - 14), i + 1);
    let rsi = NaN;
    if (rsiSlice.length === 15) {
      let gains = 0;
      let losses = 0;
      for (let j = 1; j < rsiSlice.length; j++) {
        const diff = rsiSlice[j].close - rsiSlice[j - 1].close;
        if (diff >= 0) gains += diff;
        else losses -= diff;
      }
      const avgGain = gains / 14;
      const avgLoss = losses / 14;
      if (avgLoss === 0) rsi = 100;
      else if (avgGain === 0) rsi = 0;
      else {
        const rs = avgGain / avgLoss;
        rsi = 100 - 100 / (1 + rs);
      }
    }

    return {
      ...p,
      bb_mid: has20 ? mean20 : NaN,
      bb_upper: has20 ? mean20 + 2 * stdDev : NaN,
      bb_lower: has20 ? mean20 - 2 * stdDev : NaN,
      ma20: has20 ? mean20 : NaN,
      ma50: has50 ? mean50 : NaN,
      ma200: has200 ? mean200 : NaN,
      rsi,
    };
  });

  const allTradeMarkers = showTrades
    ? collectTradeMarkers(
        trades,
        ticker,
        prices.map((p) => p.date),
      )
    : [];
  const tradeMarkers = capMarkers(allTradeMarkers);
  // Surfaced beside the toggle so a thinned history isn't silently truncated (#7797).
  const hiddenTradeCount = allTradeMarkers.length - tradeMarkers.length;

  // 7d / 30d change calculations
  const latestClose = rawPrices[rawPrices.length - 1]?.close ?? NaN;
  const latestCurrency = rawPrices[rawPrices.length - 1]?.currency ?? displayCurrency;

  const lookup = (days: number): number => {
    if (!rawPrices.length) return NaN;
    const target = new Date(rawPrices[rawPrices.length - 1].date);
    target.setDate(target.getDate() - days);
    for (let i = rawPrices.length - 1; i >= 0; i--) {
      const d = new Date(rawPrices[i].date);
      if (d <= target) return rawPrices[i].close;
    }
    return NaN;
  };

  const close7 = lookup(7);
  const close30 = lookup(30);
  const change7dValue =
    Number.isFinite(latestClose) && Number.isFinite(close7)
      ? latestClose - close7
      : NaN;
  const change7dPct =
    Number.isFinite(latestClose) && Number.isFinite(close7)
      ? (latestClose / close7 - 1) * 100
      : NaN;
  const change30dValue =
    Number.isFinite(latestClose) && Number.isFinite(close30)
      ? latestClose - close30
      : NaN;
  const change30dPct =
    Number.isFinite(latestClose) && Number.isFinite(close30)
      ? (latestClose / close30 - 1) * 100
      : NaN;

  const formatChangeSummary = (absoluteChange: number, percentChange: number) => {
    const parts: string[] = [];

    if (Number.isFinite(absoluteChange)) {
      parts.push(formatDisplayAmount(absoluteChange, latestCurrency));
    }

    if (Number.isFinite(percentChange)) {
      const pctText = percent(percentChange, 1);
      parts.push(parts.length ? `(${pctText})` : pctText);
    }

    return parts.length ? parts.join(" ") : "—";
  };

  const positions = data?.positions ?? [];

  return (
    <div style={containerStyle}>
      {variant === "drawer" && (
        <div
          role="separator"
          aria-label={t("instrumentDetail.resizeDetails")}
          aria-orientation="vertical"
          aria-valuemin={MIN_DRAWER_WIDTH}
          aria-valuemax={viewportWidth}
          aria-valuenow={Math.round(drawerWidth)}
          tabIndex={0}
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerUp}
          onPointerCancel={handleResizePointerUp}
          onKeyDown={handleResizeKeyDown}
          style={{
            position: "fixed",
            top: 0,
            bottom: 0,
            left: `calc(100vw - ${drawerWidth}px)`,
            width: "10px",
            zIndex: 1,
            cursor: "ew-resize",
            touchAction: "none",
          }}
        />
      )}
      {onClose && variant === "drawer" && (
        <button aria-label={t("instrumentDetail.closeDetails")} onClick={onClose} style={{ float: "right" }}>
          ✕
        </button>
      )}
      {variant === "drawer" && canExpandDrawer(viewportWidth) && (
        <button
          type="button"
          aria-label={t("instrumentDetail.expandDetails")}
          onClick={toggleExpanded}
          style={{ float: "right", marginRight: "0.5rem" }}
        >
          {drawerWidth >= expandedDrawerWidth(viewportWidth) - 1
            ? "↘"
            : "↗"}
        </button>
      )}
      {variant === "drawer" && (
        <Link
          to={`/research/${ticker}`}
          style={{ color: palette.link, float: "right", marginRight: "0.5rem" }}
        >
          {t("instrumentDetail.viewFullPage")}
        </Link>
      )}
      {signal && (
        <div style={{ marginBottom: "0.5rem" }}>
          <strong>{signal.action.toUpperCase()}</strong> – {signal.reason}
          {signal.confidence != null && (
            <div>
              {t("instrumentDetail.signalStrength")}{" "}
              {signal.confidence >= 0.75
                ? t("instrumentDetail.strengthStrong")
                : signal.confidence >= 0.5
                  ? t("instrumentDetail.strengthModerate")
                  : t("instrumentDetail.strengthWeak")}
              {` (${Math.round(signal.confidence * 100)}%)`}
            </div>
          )}
          {signal.factors && signal.factors.length ? (
            <ul style={{ margin: "0.25rem 0 0 1.1rem" }}>
              {signal.factors.map((factor, idx) => (
                <li key={idx}>{factor}</li>
              ))}
            </ul>
          ) : (
            signal.rationale && <div>{signal.rationale}</div>
          )}
        </div>
      )}
      <div
        className="flex-wrap-row"
        style={{
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "0.2rem",
        }}
      >
        <h2 style={{ marginBottom: 0 }}>{name}</h2>
        <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
          <WorkspaceTabsInlineToggle />
          <RelativeViewToggle />
        </div>
      </div>
      {isIndex ? (
        <div style={{ fontSize: "0.85rem", color: palette.muted }}>
          {ticker} • {displayCurrency}
        </div>
      ) : (
      <div style={{ fontSize: "0.85rem", color: palette.muted }}>
        {ticker} • {displayCurrency} • {translateInstrumentType(t, instrument_type)} • {" "}
        {sector && (
          <>
            <span data-testid="instrument-sector">{sector}</span>
            {" • "}
          </>
        )}
        {data && (
          <>
            <span data-testid="instrument-ongoing-charge">
              {t("instrumentDetail.ongoingCharge", {
                value:
                  typeof data.ongoing_charge_pct === "number"
                    ? percent(data.ongoing_charge_pct)
                    : t("fundCharges.unknown"),
              })}
            </span>
            {" • "}
          </>
        )}
        <Link to={editLink} style={{ color: palette.link, textDecoration: "none" }}>
          {t("instrumentDetail.edit")}
        </Link>
      </div>
      )}
      <div style={{ fontSize: "0.85rem", marginBottom: "1rem" }}>
        <span
          style={{
            color: Number.isFinite(change7dPct)
              ? change7dPct >= 0
                ? palette.positive
                : palette.negative
              : undefined,
          }}
        >
          {t("instrumentDetail.change7d")}{" "}
          {loading ? (
            <TextSkeleton width="4rem" label={t("app.loading")} />
          ) : (
            formatChangeSummary(change7dValue, change7dPct)
          )}
        </span>
        {" • "}
        <span
          style={{
            color: Number.isFinite(change30dPct)
              ? change30dPct >= 0
                ? palette.positive
                : palette.negative
              : undefined,
          }}
        >
          {t("instrumentDetail.change30d")}{" "}
          {loading ? (
            <TextSkeleton width="4rem" label={t("app.loading")} />
          ) : (
            formatChangeSummary(change30dValue, change30dPct)
          )}
        </span>
      </div>
      {err && <p style={{ color: palette.negative }}>{err}</p>}

      {/* Chart */}
      <div style={{ marginBottom: "0.5rem" }}>
        <label style={{ fontSize: "0.85rem", marginRight: "1rem" }}>
          {t("instrumentDetail.range")}
          <select
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            style={{ marginLeft: "0.25rem" }}
            disabled={priceMode === "intraday"}
          >
            <option value={7}>{t("instrumentDetail.rangeOptions.1w")}</option>
            <option value={30}>{t("instrumentDetail.rangeOptions.1m")}</option>
            <option value={365}>{t("instrumentDetail.rangeOptions.1y")}</option>
            <option value={3650}>{t("instrumentDetail.rangeOptions.10y")}</option>
            <option value={0}>{t("instrumentDetail.rangeOptions.max")}</option>
          </select>
        </label>
        {priceMode === "close" && compareTickers.length === 0 && (
          <>
            <label style={{ fontSize: "0.85rem" }}>
              <input
                type="checkbox"
                checked={showBollinger}
                onChange={(e) => setShowBollinger(e.target.checked)}
              />{" "}
              {t("instrumentDetail.bollingerBands")}
            </label>
            {!isIndex && (
              <label style={{ fontSize: "0.85rem", marginLeft: "0.5rem" }}>
                <input
                  type="checkbox"
                  checked={showTrades}
                  onChange={(e) => setShowTrades(e.target.checked)}
                />{" "}
                {t("instrumentDetail.tradeMarkers")}
              </label>
            )}
            {hiddenTradeCount > 0 && (
              <span
                data-testid="trade-markers-hidden"
                style={{ fontSize: "0.75rem", marginLeft: "0.25rem", color: palette.muted }}
              >
                {t("instrumentDetail.tradeMarkersHidden", { count: hiddenTradeCount })}
              </span>
            )}
            <label style={{ fontSize: "0.85rem", marginLeft: "0.5rem" }}>
              <input
                type="checkbox"
                checked={showMA20}
                onChange={(e) => setShowMA20(e.target.checked)}
              />{" "}
              {t("instrumentDetail.ma20")}
            </label>
            <label style={{ fontSize: "0.85rem", marginLeft: "0.5rem" }}>
              <input
                type="checkbox"
                checked={showMA50}
                onChange={(e) => setShowMA50(e.target.checked)}
              />{" "}
              {t("instrumentDetail.ma50")}
            </label>
            <label style={{ fontSize: "0.85rem", marginLeft: "0.5rem" }}>
              <input
                type="checkbox"
                checked={showMA200}
                onChange={(e) => setShowMA200(e.target.checked)}
              />{" "}
              {t("instrumentDetail.ma200")}
            </label>
            <label style={{ fontSize: "0.85rem", marginLeft: "0.5rem" }}>
              <input
                type="checkbox"
                checked={showRSI}
                onChange={(e) => setShowRSI(e.target.checked)}
              />{" "}
              {t("instrumentDetail.rsi")}
            </label>
          </>
        )}
        <label style={{ fontSize: "0.85rem", marginLeft: "0.5rem" }}>
          <input
            type="checkbox"
            checked={priceMode === "intraday"}
            onChange={(e) =>
              setPriceMode(e.target.checked ? "intraday" : "close")
            }
            disabled={!intradaySupported || compareTickers.length > 0}
          />{" "}
          {t("instrumentDetail.intraday")}
        </label>
      </div>
      {/* Comparisons are rebased against this instrument, so without its
          prices there is nothing to compare to. */}
      {priceMode === "close" && !loading && rawPrices.length > 0 && (
        <CompareSeriesPanel
          ticker={ticker}
          days={days}
          basePoints={rawPrices}
          tickers={compareTickers}
          onTickersChange={setCompareTickers}
          errorColor={palette.negative}
        />
      )}
      {intradayError && (
        <div style={{ color: palette.negative, marginBottom: "0.5rem" }}>
          {t("instrumentDetail.intradayUnavailable")}
        </div>
      )}
      {priceMode === "intraday" ? (
        intradayLoading ? (
          <ChartSkeleton height={220} label={t("app.loading")} />
        ) : (
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={intradayPrices}>
              <XAxis dataKey="timestamp" hide />
              <YAxis domain={["auto", "auto"]} />
              <Tooltip
                wrapperStyle={{ color: "#000" }}
                labelStyle={{ color: "#000" }}
              />
              <Line type="monotone" dataKey="close" dot={false} />
            </LineChart>
          </ResponsiveContainer>
        )
      ) : loading ? (
        <ChartSkeleton height={220} label={t("app.loading")} />
      ) : compareTickers.length > 0 ? null : (
        <ResponsiveContainer width="100%" height={220}>
          <LineChart data={prices}>
            <XAxis dataKey="date" hide />
            <YAxis yAxisId="price" domain={["auto", "auto"]} />
            {showRSI && (
              <YAxis yAxisId="rsi" domain={[0, 100]} orientation="right" />
            )}
            <Tooltip
              wrapperStyle={{ color: "#000" }}
              labelStyle={{ color: "#000" }}
              {...(tradeMarkers.length > 0
                ? {
                    content: (props: TooltipContentProps) => (
                      <TradeTooltipContent {...props} markers={tradeMarkers} />
                    ),
                  }
                : {})}
            />
            {tradeMarkers.map((marker) => (
              <ReferenceLine
                key={marker.key}
                x={marker.date}
                yAxisId="price"
                stroke={
                  marker.side === "buy" ? BUY_MARKER_COLOR : SELL_MARKER_COLOR
                }
                strokeWidth={1.5}
              />
            ))}
            {showBollinger && (
              <>
                <Line
                  type="monotone"
                  dataKey="bb_upper"
                  stroke="#8884d8"
                  dot={false}
                  strokeDasharray="3 3"
                  yAxisId="price"
                />
                <Line
                  type="monotone"
                  dataKey="bb_mid"
                  stroke="#ff7300"
                  dot={false}
                  strokeDasharray="5 5"
                  yAxisId="price"
                />
                <Line
                  type="monotone"
                  dataKey="bb_lower"
                  stroke="#8884d8"
                  dot={false}
                  strokeDasharray="3 3"
                  yAxisId="price"
                />
              </>
            )}
            {showMA20 && (
              <Line
                type="monotone"
                dataKey="ma20"
                stroke="#ff7300"
                dot={false}
                yAxisId="price"
              />
            )}
            {showMA50 && (
              <Line
                type="monotone"
                dataKey="ma50"
                stroke="#00bfff"
                dot={false}
                yAxisId="price"
              />
            )}
            {showMA200 && (
              <Line
                type="monotone"
                dataKey="ma200"
                stroke="#800080"
                dot={false}
                yAxisId="price"
              />
            )}
            {showRSI && (
              <Line
                type="monotone"
                dataKey="rsi"
                stroke="#ff0000"
                dot={false}
                yAxisId="rsi"
              />
            )}
            <Line type="monotone" dataKey="close" dot={false} yAxisId="price" />
          </LineChart>
        </ResponsiveContainer>
      )}

      {!isIndex && (
        <FxReturnSplitPanel
          ticker={ticker}
          days={days}
          mutedColor={palette.muted}
          positiveColor={palette.positive}
          negativeColor={palette.negative}
        />
      )}

      {!hidePositions && (
        <>
          {/* Positions */}
          <h3 style={{ marginTop: "1.5rem" }}>{t("instrumentDetail.positions")}</h3>
          <InstrumentPositionsTable
            positions={positions}
            loading={loading}
            positiveColor={palette.positive}
            negativeColor={palette.negative}
            linkColor={palette.link}
            mutedColor={palette.muted}
            resolveOwnerName={resolveOwnerName}
          />
        </>
      )}

      {/* Recent Prices */}
      <h3>{t("instrumentDetail.recentPrices")}</h3>
      <table
        className={tableStyles.table}
        style={{ fontSize: "0.85rem", marginBottom: "1rem" }}
      >
        <thead>
          <tr>
            <th className={tableStyles.cell}>{t("instrumentDetail.priceColumns.date")}</th>
            <th className={`${tableStyles.cell} ${tableStyles.right}`}>{t(`instrumentDetail.priceColumns.${isIndex ? "indexClose" : "close"}`)}</th>
            <th className={`${tableStyles.cell} ${tableStyles.right}`}>{t(`instrumentDetail.priceColumns.${isIndex ? "indexDelta" : "delta"}`)}</th>
            <th className={`${tableStyles.cell} ${tableStyles.right}`}>{t("instrumentDetail.priceColumns.deltaPct")}</th>
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <TableRowsSkeleton
              rows={5}
              colSpan={4}
              label={t("app.loading")}
              cellClassName={`${tableStyles.cell} ${tableStyles.center}`}
            />
          ) : prices.length ? (
            prices
              .slice(-60)
              .reverse()
              .map((p) => {
                const colour = Number.isFinite(p.change)
                  ? p.change >= 0
                    ? palette.positive
                    : palette.negative
                  : undefined;
                return (
                  <tr key={p.date}>
                    <td className={tableStyles.cell}>
                      {formatDateISO(new Date(p.date))}
                    </td>
                    <td className={`${tableStyles.cell} ${tableStyles.right}`}>
                      {formatDisplayAmount(p.close, p.currency)}
                    </td>
                    <td
                      className={`${tableStyles.cell} ${tableStyles.right}`}
                      style={{ color: colour }}
                    >
                      {formatDisplayAmount(p.change, p.currency)}
                    </td>
                    <td
                      className={`${tableStyles.cell} ${tableStyles.right}`}
                      style={{ color: colour }}
                    >
                      {Number.isFinite(p.change_pct) ? (
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "flex-end",
                            gap: "0.25rem",
                            fontVariantNumeric: "tabular-nums",
                          }}
                        >
                          {p.change_pct >= 0 ? (
                            <ArrowUpRight size={12} />
                          ) : (
                            <ArrowDownRight size={12} />
                          )}
                          {percent(p.change_pct, 2)}
                        </span>
                      ) : (
                        percent(p.change_pct, 2)
                      )}
                    </td>
                  </tr>
                );
              })
          ) : (
            <tr>
              <td
                colSpan={4}
                className={`${tableStyles.cell} ${tableStyles.center}`}
                style={{ color: palette.muted }}
              >
                {t("instrumentDetail.noPriceData")}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

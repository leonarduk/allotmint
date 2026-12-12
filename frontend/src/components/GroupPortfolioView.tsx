// src/components/GroupPortfolioView.tsx
import {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  Fragment,
  Suspense,
  lazy,
  type ChangeEvent,
  type ReactNode,
} from "react";

import type {
  GroupPortfolio,
  SectorContribution,
  RegionContribution,
  InstrumentSummary,
  InstrumentGroupDefinition,
  OwnerSummary,
  AllInCost,
  Holding,
  OwnerTotalReturn,
} from "../types";
import {
  getGroupPortfolio,
  getGroupSectorContributions,
  getGroupRegionContributions,
  getGroupInstruments,
  listInstrumentGroupingDefinitions,
} from "../api";
import * as api from "../api";
import { HoldingsTable } from "./HoldingsTable";
import { useLiveQuotes } from "../hooks/useLiveQuotes";
import { useInstrumentSelection } from "../hooks/useInstrumentSelection";
import {
  GROUP_BENCHMARK_METRIC_LABEL_KEYS,
  useGroupBenchmarkMetrics,
} from "../hooks/useGroupBenchmarkMetrics";
import { applyLiveDayChange } from "../lib/liveValuation";
import { dayChangeShift } from "../lib/dayChange";
import { InstrumentDetail } from "./InstrumentDetail";
import { TopMoversSummary } from "./TopMoversSummary";
import { IndexBenchmarkRows, IndexRowsToggle } from "./IndexBenchmarkRows";
import { useShowIndexRows } from "../hooks/useShowIndexRows";
import TableRowsSkeleton from "./skeletons/TableRowsSkeleton";
import TextSkeleton from "./skeletons/TextSkeleton";
import LoadingStatus from "./skeletons/LoadingStatus";
import { percent, wholeNumber } from "../lib/money";
import FractionMetric from "./FractionMetric";
import InfoTip from "./InfoTip";
import {
  DRAWDOWN_RANGE,
  RETURN_RANGE,
  TRACKING_ERROR_RANGE,
} from "../lib/metricPlausibility";
import PortfolioSummary, { computePortfolioTotals } from "./PortfolioSummary";
import { PropertyEquitySummary } from "./PropertyEquitySummary";
import { buildPortfolioSentence, dayMove } from "../lib/portfolioSentence";
import { dayGainFigure, selectYearGain, toGroupYear, toOwnerYear } from "../lib/gainPeriod";
import FundChargesSummary from "./FundChargesSummary";

// Split out so the forecast code is not part of the Dashboard's first load.
const DashboardPlanStatus = lazy(() => import("./DashboardPlanStatus"));
import { computeFundCharges, selectAllInCost } from "../lib/fundCharges";
import { CostBasisChecklist } from "./CostBasisChecklist";
import { translateInstrumentType } from "../lib/instrumentType";
import { useFetch } from "../hooks/useFetch";
import { isFresh, readFetchCache, runDeduped } from "../utils/fetchCache";
import tableStyles from "../styles/table.module.css";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useConfig } from "../ConfigContext";
import { useReportingCurrency } from "../hooks/useReportingCurrency";
import { getGroupDisplayName } from "../utils/groups";
import { RelativeViewToggle } from "./RelativeViewToggle";
import { useMenuView } from "../lib/menuView";
import { WorkspaceTabsInlineToggle } from "./WorkspaceTabsInlineToggle";
import { preloadInstrumentHistory } from "../hooks/useInstrumentHistory";
import { isCashInstrument } from "../lib/instruments";
import { formatDateISO } from "../lib/date";
import { accountLabel as accountName } from "../utils/accountTypes";
import { createOwnerDisplayLookup, getOwnerDisplayName } from "../utils/owners";
import { OwnerAccountTabs } from "./OwnerAccountTabs";
import { buildOwnerTabs } from "../lib/ownerTabs";
import {
  PieChart,
  Pie,
  Cell,
  ResponsiveContainer,
  Tooltip,
  Legend,
  BarChart,
  Bar,
  XAxis,
  YAxis,
} from "recharts";
import { createPieLabelRenderers } from "../lib/pieLabels";
import { BadgeCheck, LineChart, Shield } from "lucide-react";
import { toRollupRows, toScopedHoldingRows } from "../lib/rollupAdapter";
import { withTrailingChanges } from "../lib/holdingsTrailingChanges";
import { OwnerPortfolioActions } from "./OwnerPortfolioActions";
import { FirstRunHelpBanner } from "./FirstRunHelpBanner";
import { SinceLastVisitDigest } from "./SinceLastVisitDigest";
import { PricingAsOf } from "./PricingAsOf";
import { PriceTimeNote } from "./PriceTimestamps";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { GlossaryLink } from "./GlossaryModal";
import { accountPagePath, isModeEnabled, readRouteScopeQuery } from "../routes/registry";
import { useViewportWidth } from "../hooks/useViewportWidth";
import { useOwnerSleeveControl } from "../hooks/useOwnerSleeveControl";
import { useAccountTotalReturns } from "../hooks/useAccountTotalReturns";

// Loads its own dates once the page is up, so it is not part of first render (#12075).
const DataFreshness = lazy(() => import("./DataFreshness"));

const PIE_COLORS = [
  "#8884d8",
  "#82ca9d",
  "#ffc658",
  "#ff8042",
  "#8dd1e1",
  "#a4de6c",
  "#d0ed57",
  "#ffc0cb",
];

const INLINE_PIE_LABEL_MIN_WIDTH = 640;

// Backs hand-edited grouping config that changes at most once a day, so a
// five-minute window is generous rather than risky -- and it is still
// refreshed on expiry behind whatever is already rendered.
const GROUPING_DEFINITIONS_TTL_MS = 5 * 60_000;
const GROUPING_DEFINITIONS_CACHE_KEY = "instrument-grouping-definitions";

const DAY_CHANGE_BASELINE_EPSILON = 1e-2;
// Warn when a single holding represents more than this share of the full portfolio.
const CONCENTRATION_THRESHOLD_PCT = 20;
const CASH_DRAG_THRESHOLD_PCT = 5;
// JSDOM has no layout engine; these give Recharts a non-zero initial size in tests.
const TYPE_CHART_INITIAL_DIMENSION = { width: 800, height: 240 };
const CONTRIBUTION_CHART_INITIAL_DIMENSION = { width: 800, height: 300 };
const CONTRIB_ROW_HEIGHT_PX = 28;
const CONTRIB_AXIS_HEIGHT_PX = 40;
const CONTRIB_MIN_HEIGHT_PX = 160;

// One fixed-height row per category so every sector/region label is shown in full.
const contribChartHeight = (rows: number): number =>
  Math.max(CONTRIB_MIN_HEIGHT_PX, rows * CONTRIB_ROW_HEIGHT_PX + CONTRIB_AXIS_HEIGHT_PX);

// ``shift`` is what comes off ``value`` to give the starting value: ``delta``,
// except for a live day change beside a stored value (#12074).
const computeDayChangePct = (value: number, delta: number, shift: number = delta): number | null => {
  if (!Number.isFinite(value) || !Number.isFinite(delta)) {
    return null;
  }

  const baseline = value - shift;

  if (!Number.isFinite(baseline) || Math.abs(baseline) < DAY_CHANGE_BASELINE_EPSILON) {
    return null;
  }

  return (delta / baseline) * 100;
};

// Trailing-window price changes shown beside Day Change (#10746).
const PERIOD_CHANGES = [
  { key: "1w", field: "change_1w_gbp" },
  { key: "1m", field: "change_1m_gbp" },
  { key: "1y", field: "change_1y_gbp" },
  { key: "3y", field: "change_3y_gbp" },
] as const;
type PeriodKey = (typeof PERIOD_CHANGES)[number]["key"];
// ``value`` is the current market value of the holdings with a known change;
// the % is over their start-of-window value, ``value - change``.
type PeriodTotals = Record<PeriodKey, { change: number; value: number; known: boolean }>;
type PeriodChange = { key: PeriodKey; change: number | null; pct: number | null };

const emptyPeriodTotals = (): PeriodTotals => ({
  "1w": { change: 0, value: 0, known: false },
  "1m": { change: 0, value: 0, known: false },
  "1y": { change: 0, value: 0, known: false },
  "3y": { change: 0, value: 0, known: false },
});

// Owner total-return windows (#10763), in column order.
const TOTAL_RETURN_WINDOWS = [
  { key: "1y", days: 365 },
  { key: "3y", days: 1095 },
] as const;
const TOTAL_RETURN_DAYS = TOTAL_RETURN_WINDOWS.map(({ days }) => days);
type TotalReturnKey = (typeof TOTAL_RETURN_WINDOWS)[number]["key"];

/** Visible, keyboard/touch-accessible definition for a Total Return header (#11702). */
function TotalReturnInfo({ windowKey }: { windowKey: TotalReturnKey }) {
  const { t } = useTranslation();
  return (
    <InfoTip
      label={t("group.ownerTable.totalReturnInfoLabel")}
      to="/metrics-explained#time-weighted-return"
    >
      {`${t(`group.ownerTable.totalReturnHelp_${windowKey}`)} ${t("group.ownerTable.totalReturnPerformanceNote")}`}
    </InfoTip>
  );
}
// Per window: absent while loading, null when unavailable.
type OwnerTotalReturns = Partial<Record<TotalReturnKey, OwnerTotalReturn | null>>;

// Only holdings with a known change count toward the % base, so a holding
// without enough price history doesn't dilute the figure.
const addPeriodChanges = (totals: PeriodTotals, holding: Holding, market: number): void => {
  for (const { key, field } of PERIOD_CHANGES) {
    const change = holding[field];
    if (typeof change !== "number" || !Number.isFinite(change) || !Number.isFinite(market)) continue;
    totals[key].change += change;
    totals[key].value += market;
    totals[key].known = true;
  }
};

const summarisePeriodChanges = (totals: PeriodTotals): PeriodChange[] =>
  PERIOD_CHANGES.map(({ key }) => {
    const { change, value, known } = totals[key];
    return known
      ? { key, change, pct: computeDayChangePct(value, change) } // change / (value - change)
      : { key, change: null, pct: null };
  });

const changeColor = (value: number | null): string | undefined =>
  value === null ? undefined : value >= 0 ? "var(--gain-positive)" : "var(--gain-negative)";

type PortfolioInsight =
  | { kind: "concentration"; message: string }
  | { kind: "duplication"; message: string }
  | { kind: "cash_drag"; message: string }
  | null;

const computeConcentrationInsight = (
  accounts: GroupPortfolio["accounts"],
  t: TFunction,
): PortfolioInsight => {
  const holdingsByTicker = new Map<string, number>();
  let total = 0;

  for (const account of accounts) {
    for (const holding of account.holdings ?? []) {
      const ticker = holding.ticker?.trim();
      const marketValue = holding.market_value_gbp ?? 0;
      if (!ticker || !Number.isFinite(marketValue) || marketValue <= 0) continue;

      total += marketValue;
      holdingsByTicker.set(ticker, (holdingsByTicker.get(ticker) ?? 0) + marketValue);
    }
  }

  if (total <= 0) return null;

  let topTicker: string | null = null;
  let topMarketValue = 0;
  for (const [ticker, marketValue] of holdingsByTicker.entries()) {
    if (
      marketValue > topMarketValue ||
      (marketValue === topMarketValue && topTicker !== null && ticker < topTicker)
    ) {
      topTicker = ticker;
      topMarketValue = marketValue;
    }
  }

  if (!topTicker || topMarketValue <= 0) return null;

  const topSharePct = (topMarketValue / total) * 100;
  if (topSharePct <= CONCENTRATION_THRESHOLD_PCT) return null;

  return {
    kind: "concentration",
    message: t("group.insightConcentration", {
      ticker: topTicker,
      percent: percent(topSharePct),
    }),
  };
};

const computeDuplicationInsight = (
  accounts: GroupPortfolio["accounts"],
  t: TFunction,
): PortfolioInsight => {
  const tickerAccounts = new Map<
    string,
    { accounts: Set<string>; totalMarketValue: number }
  >();

  for (const [accountIndex, account] of accounts.entries()) {
    // Treat separate account rows as distinct even when owner/type labels match.
    const accountKey = `${account.owner ?? "unknown"}::${account.account_type ?? "unknown"}::${accountIndex}`;
    for (const holding of account.holdings ?? []) {
      const ticker = holding.ticker?.trim();
      if (
        !ticker ||
        isCashInstrument({
          instrument_type: holding.instrument_type,
          ticker: holding.ticker,
        })
      ) {
        continue;
      }

      const entry =
        tickerAccounts.get(ticker) ?? { accounts: new Set<string>(), totalMarketValue: 0 };
      entry.accounts.add(accountKey);

      const marketValue = holding.market_value_gbp ?? 0;
      if (Number.isFinite(marketValue) && marketValue > 0) {
        entry.totalMarketValue += marketValue;
      }

      tickerAccounts.set(ticker, entry);
    }
  }

  let bestTicker: string | null = null;
  let bestCount = 1;
  let bestMarketValue = 0;
  for (const [ticker, { accounts: accountSet, totalMarketValue }] of tickerAccounts.entries()) {
    const count = accountSet.size;
    if (
      count > bestCount ||
      (count === bestCount && totalMarketValue > bestMarketValue) ||
      (count === bestCount &&
        totalMarketValue === bestMarketValue &&
        bestTicker !== null &&
        ticker < bestTicker)
    ) {
      bestTicker = ticker;
      bestCount = count;
      bestMarketValue = totalMarketValue;
    }
  }

  if (!bestTicker || bestCount < 2) return null;
  return {
    kind: "duplication",
    message: t("group.insightDuplication", { ticker: bestTicker, accountCount: bestCount }),
  };
};

const computeCashDragInsight = (
  accounts: GroupPortfolio["accounts"],
  t: TFunction,
): PortfolioInsight => {
  let total = 0;
  let cash = 0;

  for (const account of accounts) {
    for (const holding of account.holdings ?? []) {
      const marketValue = holding.market_value_gbp ?? 0;
      if (!Number.isFinite(marketValue) || marketValue <= 0) continue;
      total += marketValue;
      if (
        isCashInstrument({
          instrument_type: holding.instrument_type,
          ticker: holding.ticker,
        })
      ) {
        cash += marketValue;
      }
    }
  }

  if (total <= 0 || cash <= 0) return null;
  const cashPct = (cash / total) * 100;
  if (cashPct <= CASH_DRAG_THRESHOLD_PCT) return null;
  return {
    kind: "cash_drag",
    message: t("group.insightCashDrag", { percent: percent(cashPct) }),
  };
};

type Props = {
  slug: string;
  owners?: OwnerSummary[];
  onTradeInfo?: (
    info:
      | {
          as_of?: string | null;
          trades_this_month?: number | null;
          trades_remaining?: number | null;
        }
      | null,
  ) => void;
  /** Page-level warnings. The simple view shows them under the plan status. */
  notices?: ReactNode;
  /** True while `owners` is still empty only because it has not loaded. */
  ownersPending?: boolean;
};

/* ────────────────────────────────────────────────────────────
 * Component
 * ────────────────────────────────────────────────────────── */
export function GroupPortfolioView({ slug, owners, onTradeInfo, notices, ownersPending }: Props) {
  const simpleView = useMenuView() === "simple";
  const showInlinePieLabels = useViewportWidth() >= INLINE_PIE_LABEL_MIN_WIDTH;
  const location = useLocation();
  const [, setSearchParams] = useSearchParams();
  const routeScope = readRouteScopeQuery(location.search);
  const { t } = useTranslation();
  const {
    relativeViewEnabled,
    enableAdvancedAnalytics = true,
    familyMvpEnabled,
    tabs,
    disabledTabs,
  } = useConfig();
  const accountsPageEnabled = isModeEnabled("accounts", tabs, disabledTabs);
  const pensionPageEnabled = isModeEnabled("pension", tabs, disabledTabs);
  const reporting = useReportingCurrency();
  const [asOfOverride, setAsOfOverride] = useState<string | null>(null);
  const [instrumentRefreshVersion, setInstrumentRefreshVersion] = useState(0);
  const activeOwner: string | null = routeScope.owner || null;
  const activeAccountType: string | null = routeScope.account || null;
  // Per-owner tags only: a group view never offers one tag for a ticker several owners hold (#9839).
  const sleeveControl = useOwnerSleeveControl(activeOwner);

  const fetchPortfolio = useCallback(
    () => getGroupPortfolio(slug, { asOf: asOfOverride ?? undefined }),
    [slug, asOfOverride],
  );
  const {
    data: portfolio,
    loading,
    error: portfolioError,
    refetch: refetchPortfolio,
  } = useFetch<GroupPortfolio>(fetchPortfolio, [slug, asOfOverride], !!slug, {
    // The single slowest call on the page (~10.7s server-side, #7215). Without
    // a cache key every return to the overview paid that again from cold,
    // behind a blank skeleton. The "Refresh" control calls `refetchPortfolio`,
    // which forces past the TTL, so a deliberate refresh is still never stale.
    cacheKey: `portfolio-group:${slug}:${asOfOverride ?? ""}`,
  });

  const fetchSector = useCallback(
    () =>
      activeOwner
        ? api.getOwnerSectorContributions(activeOwner, {
            asOf: asOfOverride ?? undefined,
          })
        : getGroupSectorContributions(slug, { asOf: asOfOverride ?? undefined }),
    [activeOwner, slug, asOfOverride],
  );
  const fetchRegion = useCallback(
    () => getGroupRegionContributions(slug, { asOf: asOfOverride ?? undefined }),
    [slug, asOfOverride],
  );
  const { data: sectorContrib } = useFetch<SectorContribution[]>(
    fetchSector,
    [activeOwner, slug, asOfOverride, enableAdvancedAnalytics],
    !!slug && enableAdvancedAnalytics,
    {
      cacheKey: activeOwner
        ? `owner-sectors:${activeOwner}:${asOfOverride ?? ""}`
        : `group-sectors:${slug}:${asOfOverride ?? ""}`,
    },
  );
  const { data: regionContrib } = useFetch<RegionContribution[]>(
    fetchRegion,
    [slug, asOfOverride, enableAdvancedAnalytics],
    !!slug && !activeOwner && enableAdvancedAnalytics,
    { cacheKey: `group-regions:${slug}:${asOfOverride ?? ""}` },
  );
  // All-in annual cost (#10482): fund charges plus fees actually paid. Priced
  // from cached data server-side, so it never triggers a fetch from sources.
  const fetchAllInCost = useCallback(
    () =>
      activeOwner ? api.getOwnerAllInCost(activeOwner) : api.getGroupAllInCost(slug),
    [activeOwner, slug],
  );
  const { data: allInCostData } = useFetch<AllInCost>(
    fetchAllInCost,
    [activeOwner, slug],
    !!slug,
    { cacheKey: activeOwner ? `all-in-cost:owner:${activeOwner}` : `all-in-cost:group:${slug}` },
  );
  const {
    metrics: { alpha, trackingError, maxDrawdown },
    failedMetrics,
    retrying: retryingMetrics,
    retryFailedMetrics,
  } = useGroupBenchmarkMetrics(slug, enableAdvancedAnalytics);
  const [contribTab, setContribTab] = useState<"sector" | "region">("sector");
  const [instrumentRows, setInstrumentRows] = useState<InstrumentSummary[] | null>(null);
  const [instrumentLoading, setInstrumentLoading] = useState(false);
  const [instrumentError, setInstrumentError] = useState<Error | null>(null);
  const [requestedDisplayMode, setRequestedDisplayMode] = useState<
    "flat" | "rollup" | "category" | "sector"
  >("rollup");
  const displayMode = familyMvpEnabled ? "flat" : requestedDisplayMode;
  const {
    selected: selectedInstrument,
    select: selectInstrument,
    clear: clearSelectedInstrument,
  } = useInstrumentSelection();
  const [groupDefinitions, setGroupDefinitions] = useState<
    InstrumentGroupDefinition[]
  >([]);
  const instrumentKeyRef = useRef<string | null>(null);
  const lastPortfolioAsOfRef = useRef<string | null>(null);
  const [expandedOwners, setExpandedOwners] = useState<Set<string>>(new Set());
  const [showIndexRows, setShowIndexRows] = useShowIndexRows();

  const loadGroupInstruments =
    ("getCachedGroupInstruments" in api
      ? (api as { getCachedGroupInstruments?: typeof getGroupInstruments })
          .getCachedGroupInstruments
      : undefined) ?? getGroupInstruments;

  const ownerLookup = useMemo(
    () => createOwnerDisplayLookup(owners ?? []),
    [owners],
  );

  useEffect(() => {
    setAsOfOverride(null);
  }, [slug]);

  // 1Y/3Y total return per owner slug (#10763): absent while loading, null when
  // unavailable (no transaction ledger, or the request failed).
  const [totalReturns, setTotalReturns] = useState<Record<string, OwnerTotalReturns>>({});
  const ownerSlugsKey = useMemo(
    () =>
      Array.from(new Set((portfolio?.accounts ?? []).map((acct) => acct.owner)))
        .filter((owner): owner is string => Boolean(owner))
        .sort()
        .join(","),
    [portfolio],
  );
  useEffect(() => {
    setTotalReturns({});
    if (!ownerSlugsKey) return;
    let cancelled = false;
    const requests = ownerSlugsKey.split(",").flatMap((owner) =>
      TOTAL_RETURN_WINDOWS.map(({ key, days }) => ({ owner, key, days })),
    );
    Promise.allSettled(
      requests.map(({ owner, days }) => api.getOwnerTotalReturn(owner, days, { asOf: asOfOverride })),
    ).then((results) => {
      if (cancelled) return;
      const next: Record<string, OwnerTotalReturns> = {};
      results.forEach((result, index) => {
        const { owner, key } = requests[index];
        const entry = (next[owner] ??= {});
        if (result.status === "fulfilled") {
          entry[key] = result.value;
          return;
        }
        console.warn(`${key.toUpperCase()} total return unavailable for ${owner}`, result.reason);
        entry[key] = null;
      });
      setTotalReturns(next);
    });
    return () => {
      cancelled = true;
    };
    // ``portfolio``: a refetch (after an import or edit) may change the ledgers.
  }, [ownerSlugsKey, asOfOverride, portfolio]);
  const accountTotalReturn = useAccountTotalReturns(
    expandedOwners,
    TOTAL_RETURN_DAYS,
    asOfOverride,
    portfolio,
  );

  // The group's one-year performance, for the summary sentence (#7826) and the
  // gain card (#11953), fetched only once the portfolio has loaded so it never
  // competes with that request. Undefined while loading, null if it failed.
  const [groupYear, setGroupYear] = useState<Awaited<ReturnType<typeof api.getGroupTwr>> | null>();
  const portfolioLoaded = Boolean(portfolio);
  useEffect(() => {
    setGroupYear(undefined);
    if (!slug || !portfolioLoaded) return;
    let cancelled = false;
    api
      .getGroupTwr(slug, 365, { asOf: asOfOverride })
      .then((result) => {
        if (!cancelled) setGroupYear(result);
      })
      .catch((e) => {
        // A stale request (unmounted, or slug/as-of changed) is not this
        // view's failure to report, just as its result is not applied.
        if (cancelled) return;
        console.warn("One-year TWR unavailable for group", slug, e);
        setGroupYear(null);
      });
    return () => {
      cancelled = true;
    };
  }, [slug, asOfOverride, portfolioLoaded]);

  const handleOwnerChange = useCallback(
    (owner: string | null, options?: { replace?: boolean }) => {
      const params = new URLSearchParams(location.search);
      if (owner) params.set("owner", owner);
      else params.delete("owner");
      params.delete("account");
      setSearchParams(params, options);
    },
    [location.search, setSearchParams],
  );

  const handleAccountTypeChange = useCallback(
    (accountType: string | null, options?: { replace?: boolean }) => {
      if (!activeOwner) return;
      const params = new URLSearchParams(location.search);
      params.set("owner", activeOwner);
      if (accountType) params.set("account", accountType);
      else params.delete("account");
      setSearchParams(params, options);
    },
    [activeOwner, location.search, setSearchParams],
  );

  const ownerTabs = useMemo(
    () => buildOwnerTabs(portfolio?.accounts, ownerLookup),
    [portfolio, ownerLookup],
  );

  useEffect(() => {
    if (loading || !portfolio || ownerTabs.length === 0) return;
    if (activeOwner && !ownerTabs.some((tab) => tab.value === activeOwner)) {
      handleOwnerChange(null, { replace: true });
    }
  }, [activeOwner, handleOwnerChange, loading, ownerTabs, portfolio]);

  useEffect(() => {
    if (loading || !portfolio) return;
    if (!activeOwner && activeAccountType) {
      handleOwnerChange(null, { replace: true });
    }
  }, [activeAccountType, activeOwner, handleOwnerChange, loading, portfolio]);

  useEffect(() => {
    if (!activeOwner) return;
    const owner = ownerTabs.find((tab) => tab.value === activeOwner);
    if (!owner) return;
    if (activeAccountType && !owner.accountTypes.includes(activeAccountType)) {
      handleAccountTypeChange(null, { replace: true });
    }
  }, [activeOwner, activeAccountType, handleAccountTypeChange, ownerTabs]);

  const ownerFilter = activeOwner ?? undefined;
  const accountFilter =
    activeOwner && activeAccountType ? activeAccountType : undefined;

  const allocationPath = useMemo(() => {
    const params = new URLSearchParams({ group: slug, view: contribTab });
    if (activeOwner) params.set("owner", activeOwner);
    if (activeAccountType) params.set("account", activeAccountType);
    return `/allocation?${params.toString()}`;
  }, [activeAccountType, activeOwner, contribTab, slug]);

  const handleDateChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const nextValue = event.target.value ? event.target.value : null;
      setAsOfOverride((prev) => {
        if (prev === nextValue) return prev;
        return nextValue;
      });
    },
    [],
  );

  const handleResetDate = useCallback(() => {
    setAsOfOverride(null);
  }, []);

  useEffect(() => {
    const rawAsOf = portfolio?.as_of ?? null;
    if (!rawAsOf) {
      lastPortfolioAsOfRef.current = null;
      return;
    }

    const resolved = formatDateISO(new Date(rawAsOf));
    if (lastPortfolioAsOfRef.current === resolved) {
      return;
    }

    lastPortfolioAsOfRef.current = resolved;

    if (asOfOverride && resolved !== asOfOverride) {
      setAsOfOverride(resolved);
    }
  }, [portfolio?.as_of, asOfOverride]);

  useEffect(() => {
    // Flat rows need these too, for their trailing % changes (#11628). Family
    // MVP is always flat and offers no column choice, so it skips the request.
    if (!slug || familyMvpEnabled) {
      setInstrumentRows(null);
      setInstrumentLoading(false);
      setInstrumentError(null);
      return;
    }
    const key = `${slug}::${ownerFilter ?? ""}::${accountFilter ?? ""}::${
      asOfOverride ?? ""
    }::${instrumentRefreshVersion}`;
    if (instrumentKeyRef.current !== key) {
      instrumentKeyRef.current = key;
      setInstrumentRows(null);
    }
    let cancelled = false;
    setInstrumentLoading(true);
    setInstrumentError(null);
    loadGroupInstruments(
      slug,
      {
        owner: ownerFilter,
        account_type: accountFilter,
      },
      { asOf: asOfOverride ?? undefined },
    )
      .then((rows) => {
        if (cancelled) return;
        setInstrumentRows(rows);
      })
      .catch((err) => {
        if (cancelled) return;
        setInstrumentError(
          err instanceof Error ? err : new Error(String(err)),
        );
      })
      .finally(() => {
        if (cancelled) return;
        setInstrumentLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    slug,
    ownerFilter,
    accountFilter,
    loadGroupInstruments,
    asOfOverride,
    familyMvpEnabled,
    instrumentRefreshVersion,
  ]);

  // Admin-managed grouping config, measured at ~2.1s (#7215) and changed by
  // hand at most a few times a day, but refetched on every mount of this view.
  // A long TTL keeps it off the critical path of a return visit entirely.
  useEffect(() => {
    let cancelled = false;
    const cached = readFetchCache<InstrumentGroupDefinition[]>(
      GROUPING_DEFINITIONS_CACHE_KEY,
    );
    if (cached) {
      setGroupDefinitions(cached.value);
      if (isFresh(cached, GROUPING_DEFINITIONS_TTL_MS)) return;
    }
    runDeduped(GROUPING_DEFINITIONS_CACHE_KEY, listInstrumentGroupingDefinitions)
      .then((definitions) => {
        if (!cancelled) setGroupDefinitions(definitions);
      })
      .catch((err) => {
        console.error("Failed to load instrument grouping definitions", err);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const tickers = portfolio?.accounts?.flatMap((acct) =>
      acct.holdings?.map((h) => h.ticker) ?? [],
    );
    const unique = Array.from(new Set(tickers));
    if (unique.length) {
      preloadInstrumentHistory(unique, 30).catch(() => {});
    }
  }, [portfolio]);

  useEffect(() => {
    if (onTradeInfo) {
      onTradeInfo(
        portfolio
          ? {
              as_of: portfolio.as_of,
              trades_this_month: portfolio.trades_this_month,
              trades_remaining: portfolio.trades_remaining,
            }
          : null,
      );
    }
  }, [portfolio, onTradeInfo]);

  const storedAccounts = useMemo(() => {
    const source = portfolio?.accounts ?? [];
    return source.filter((acct) => {
      if (activeOwner && acct.owner !== activeOwner) return false;
      if (activeAccountType && acct.account_type !== activeAccountType) return false;
      return true;
    });
  }, [portfolio, activeOwner, activeAccountType]);
  // A chosen pricing date shows the stored as-of valuation, so no live
  // quotes are polled or applied until "Reset to latest" (#10819).
  const liveTickers = useMemo(
    () =>
      asOfOverride
        ? []
        : storedAccounts.flatMap((acct) =>
            (acct.holdings ?? [])
              .filter((h) => !isCashInstrument({ instrument_type: h.instrument_type, ticker: h.ticker }))
              .map((h) => h.ticker),
          ),
    [storedAccounts, asOfOverride],
  );
  const liveQuotes = useLiveQuotes(liveTickers);
  // Values stay at the stored prices Pension Forecast and Strategy use; live
  // quotes only replace today's change (#12074).
  const { accounts: filteredAccounts, quoteTime: liveQuoteTime } = useMemo(
    () => applyLiveDayChange(storedAccounts, asOfOverride ? {} : liveQuotes),
    [storedAccounts, liveQuotes, asOfOverride],
  );
  // These totals include negative values (overdrawn cash); the Strategy drift
  // table leaves them out, so that difference is stated here too (#11963).
  const negativeValue = useMemo(
    () =>
      filteredAccounts
        .flatMap((acct) => acct.holdings ?? [])
        .reduce((sum, h) => sum + Math.min(h.market_value_gbp ?? 0, 0), 0),
    [filteredAccounts],
  );

  // The owner's whole portfolio value (ignoring any account-type filter, as
  // VaR is computed over every account): relative view shows VaR as a % of
  // it rather than a £ amount (#10022).
  const ownerPortfolioValue = useMemo(() => {
    if (!activeOwner || !portfolio) return null;
    const summary = portfolio.members_summary?.find((m) => m.owner === activeOwner);
    if (summary) return summary.total_value_estimate_gbp;
    return portfolio.accounts
      .filter((acct) => acct.owner === activeOwner)
      .reduce((sum, acct) => sum + (acct.value_estimate_gbp ?? 0), 0);
  }, [portfolio, activeOwner]);

  const scopedRows = useMemo(
    () => toScopedHoldingRows(filteredAccounts),
    [filteredAccounts],
  );
  const rollupRows = useMemo(
    () => toRollupRows(scopedRows, instrumentRows ?? [], portfolio?.as_of),
    [scopedRows, instrumentRows, portfolio?.as_of],
  );
  const tableRows = useMemo(() => {
    const instruments = instrumentRows ?? [];
    return displayMode === "flat"
      ? withTrailingChanges(scopedRows, scopedRows, instruments)
      : withTrailingChanges(rollupRows, scopedRows, instruments);
  }, [displayMode, scopedRows, rollupRows, instrumentRows]);
  const showAccount = useMemo(
    () => new Set(filteredAccounts.map((account) => account.account_type)).size > 1,
    [filteredAccounts],
  );

  const totals = useMemo(
    () => computePortfolioTotals(filteredAccounts),
    [filteredAccounts],
  );
  // Whose property the optional "Include property" figure covers: the owner
  // selected, else every owner in the group on screen.
  const propertyOwners = useMemo(
    () =>
      activeOwner
        ? [activeOwner]
        : [...new Set(filteredAccounts.map((account) => account.owner).filter((o): o is string => !!o))],
    [activeOwner, filteredAccounts],
  );
  // Whether the day change is known and complete, for the summary sentence:
  // totals count a missing day change or price as 0, which is not "unchanged".
  const { hasDayChange, hasUnpricedHoldings } = useMemo(() => {
    const holdings = filteredAccounts.flatMap((acct) => acct.holdings ?? []);
    return {
      hasDayChange: holdings.some(
        (h) => typeof h.day_change_gbp === "number" && Number.isFinite(h.day_change_gbp),
      ),
      // Counted whatever the cost basis, unlike totals.unpricedHoldingCount.
      hasUnpricedHoldings: holdings.some(
        (h) =>
          (h.market_value_gbp === null || h.market_value_gbp === undefined) &&
          !isCashInstrument({ instrument_type: h.instrument_type, ticker: h.ticker }),
      ),
    };
  }, [filteredAccounts]);
  const fundCharges = useMemo(
    () => computeFundCharges(filteredAccounts),
    [filteredAccounts],
  );
  const allInCost = useMemo(
    () => selectAllInCost(allInCostData, activeOwner, activeAccountType),
    [allInCostData, activeOwner, activeAccountType],
  );

  const { ownerRows, typeRows } = useMemo(() => {
    type OwnerAggregate = {
      value: number;
      dayChange: number;
      dayShift: number;
      stock: number;
      cash: number;
      periods: PeriodTotals;
      accounts: {
        key: string;
        owner: string;
        accountType: string;
        label: string;
        value: number;
        dayChange: number;
        dayShift: number;
        stock: number;
        cash: number;
        periods: PeriodTotals;
      }[];
    };
    const perOwner: Record<string, OwnerAggregate> = {};
    const perType: Record<string, number> = {};

    for (const acct of filteredAccounts) {
      const owner = acct.owner ?? "—";
      const entry =
        perOwner[owner] ||
        (perOwner[owner] = {
          value: 0,
          dayChange: 0,
          dayShift: 0,
          stock: 0,
          cash: 0,
          periods: emptyPeriodTotals(),
          accounts: [],
        });

      const accountTypeText = acct.account_type ? accountName(acct) : "";
      const accountLabel = accountTypeText
        ? acct.currency
          ? `${accountTypeText} (${acct.currency})`
          : accountTypeText
        : acct.currency ?? "—";

      const accountEntry = {
        key: `${owner}-${entry.accounts.length}`,
        owner: acct.owner ?? "",
        accountType: acct.account_type ?? "",
        label: accountLabel,
        value: acct.value_estimate_gbp ?? 0,
        dayChange: 0,
        dayShift: 0,
        stock: 0,
        cash: 0,
        periods: emptyPeriodTotals(),
      };

      entry.accounts.push(accountEntry);

      entry.value += acct.value_estimate_gbp ?? 0;

      for (const h of acct.holdings ?? []) {
        const market = h.market_value_gbp ?? 0;
        const dayChg = h.day_change_gbp ?? 0;

        const typeKey = (h.instrument_type ?? "other").toLowerCase();
        perType[typeKey] = (perType[typeKey] || 0) + market;

        entry.dayChange += dayChg;
        accountEntry.dayChange += dayChg;
        const shift = dayChangeShift(h);
        entry.dayShift += shift;
        accountEntry.dayShift += shift;
        addPeriodChanges(entry.periods, h, market);
        addPeriodChanges(accountEntry.periods, h, market);

        const isCash = isCashInstrument({
          instrument_type: h.instrument_type,
          ticker: h.ticker,
        });
        if (isCash) {
          entry.cash += market;
          accountEntry.cash += market;
        } else {
          entry.stock += market;
          accountEntry.stock += market;
        }
      }
    }

    const totalValue = totals.totalValue;

    const ownerRows = Object.entries(perOwner).map(([owner, data]) => {
      const dayChangePct = computeDayChangePct(data.value, data.dayChange, data.dayShift);
      const valuePct = totalValue > 0 ? (data.value / totalValue) * 100 : 0;
      const stockPct = totalValue > 0 ? (data.stock / totalValue) * 100 : 0;
      const cashPct = totalValue > 0 ? (data.cash / totalValue) * 100 : 0;
      const accounts = data.accounts.map((acct) => {
        const accountDayChangePct = computeDayChangePct(acct.value, acct.dayChange, acct.dayShift);
        const accountValuePct =
          totalValue > 0 ? (acct.value / totalValue) * 100 : 0;
        const accountStockPct =
          totalValue > 0 ? (acct.stock / totalValue) * 100 : 0;
        const accountCashPct =
          totalValue > 0 ? (acct.cash / totalValue) * 100 : 0;
        return {
          ...acct,
          dayChangePct: accountDayChangePct,
          periodChanges: summarisePeriodChanges(acct.periods),
          valuePct: accountValuePct,
          stockPct: accountStockPct,
          cashPct: accountCashPct,
        };
      });
      const ownerDisplay =
        owner === "—"
          ? "—"
          : getOwnerDisplayName(ownerLookup, owner, owner);
      return {
        owner,
        ownerDisplay,
        ...data,
        dayChangePct,
        periodChanges: summarisePeriodChanges(data.periods),
        valuePct,
        stockPct,
        cashPct,
        accounts,
      };
    });

    const typeRows = Object.entries(perType).map(([type, value]) => ({
      name: translateInstrumentType(t, type),
      value,
      pct: totalValue > 0 ? (value / totalValue) * 100 : 0,
    }));

    return { ownerRows, typeRows };
  }, [filteredAccounts, t, totals.totalValue, ownerLookup]);

  useEffect(() => {
    setExpandedOwners((prev) => {
      const validOwners = new Set(ownerRows.map((row) => row.owner));
      const filtered = [...prev].filter((owner) => validOwners.has(owner));
      if (filtered.length === prev.size) return prev;
      return new Set(filtered);
    });
  }, [ownerRows]);

  const toggleOwnerExpansion = useCallback((owner: string) => {
    setExpandedOwners((prev) => {
      const next = new Set(prev);
      if (next.has(owner)) {
        next.delete(owner);
      } else {
        next.add(owner);
      }
      return next;
    });
  }, []);

  const isAllPositions = activeOwner === null;
  const activeContribTab = isAllPositions ? contribTab : "sector";
  // Relative view plots gain as % of cost, not £ (#10022).
  const contribValueKey = relativeViewEnabled ? "contribution_pct" : "gain_gbp";
  // Biggest contributors first so the horizontal bars read top-to-bottom like a ranking.
  const contribRows = useMemo<(SectorContribution | RegionContribution)[]>(
    () =>
      [...((activeContribTab === "sector" ? sectorContrib : regionContrib) ?? [])].sort(
        (a, b) => (b[contribValueKey] ?? 0) - (a[contribValueKey] ?? 0),
      ),
    [activeContribTab, sectorContrib, regionContrib, contribValueKey],
  );
  const hasFilteredAccounts = filteredAccounts.length > 0;
  const portfolioInsight = useMemo<PortfolioInsight>(() => {
    // Filtered owner/account slices can look spuriously concentrated, so only surface the
    // plain-language insight for the full group view.
    if (!isAllPositions || !portfolio) return null;
    return (
      computeConcentrationInsight(portfolio.accounts ?? [], t) ??
      computeDuplicationInsight(portfolio.accounts ?? [], t) ??
      computeCashDragInsight(portfolio.accounts ?? [], t)
    );
  }, [isAllPositions, portfolio, t]);

  /* ── early-return states ───────────────────────────────── */
  if (!slug) return <p>{t("group.select")}</p>;
  if (portfolioError)
    return (
      <div>
        {notices}
        <p role="alert" style={{ color: "red" }}>
          {t("group.loadError")}
        </p>
        <button type="button" onClick={refetchPortfolio}>
          {t("common.retry")}
        </button>
      </div>
    );
  // `portfolio` (the /portfolio-group/all payload) is the single slowest call on
  // this page (measured ~10.7s server-side, see #7229/#3424). The summary
  // tiles, owner table and holdings table below are all derived from that one
  // payload, so they genuinely can't render before it resolves — but the
  // sector/region contribution section and TopMoversSummary each fetch their
  // own, independent data (see their `useFetch` calls) and must not be held
  // hostage by the portfolio call, so they render below regardless of
  // `portfolioLoading`.
  const portfolioLoading = loading || !portfolio;
  const loadingLabel = t("group.loadingPortfolio");
  const dayInput = {
    totalValue: totals.totalValue,
    totalDayChange: totals.totalDayChange,
    dayChangeBase: totals.dayChangeBase,
    hasDayChange,
    hasUnpricedHoldings,
  };
  const portfolioSentence = buildPortfolioSentence(
    t,
    {
      ...dayInput,
      // The group TWR covers every member, so it only describes the unfiltered
      // view, and only when no member is left out of it.
      oneYearTwr:
        isAllPositions && !groupYear?.partial ? (groupYear?.time_weighted_return ?? null) : null,
    },
    (value) => reporting.format(value),
  );
  const gain = {
    "1d": dayGainFigure(dayInput),
    "1y": selectYearGain(
      Boolean(activeAccountType),
      activeOwner
        ? toOwnerYear(totalReturns[activeOwner]?.["1y"])
        : toGroupYear(groupYear),
    ),
  };

  // alpha / tracking error / max drawdown are FRACTIONS from the group
  // routes; FractionMetric formats them directly and shows N/A for
  // implausible values instead of guessing a unit (#8570).

  /* ── render ────────────────────────────────────────────── */
  // 1W/1M/1Y/3Y cells (#10746): "£x (y%)", or just the % in Relative view.
  // Negative cash is real data (fees or trades booked ahead of a deposit);
  // flag it rather than leave an unexplained minus sign (#11891).
  const renderCash = (cash: number) =>
    cash < 0 ? (
      <span title={t("group.ownerTable.overdrawnHint")} data-testid="overdrawn-cash">
        {reporting.format(cash)} ({t("group.ownerTable.overdrawn")})
      </span>
    ) : (
      reporting.format(cash)
    );

  const renderPeriodCells = (periods: PeriodChange[]) =>
    periods.map(({ key, change, pct }) => (
      <td
        key={key}
        className={`${tableStyles.cell} ${tableStyles.right}`}
        style={{ color: changeColor(change) }}
      >
        {change === null
          ? "—"
          : relativeViewEnabled
            ? percent(pct)
            : `${reporting.format(change)} (${percent(pct)})`}
      </td>
    ));

  // ``undefined`` while the owner's or account's figure loads, ``null`` when
  // there is none.
  const renderTotalReturnCells = (
    entry: Pick<OwnerTotalReturn, "total_return_gbp" | "total_return_pct"> | null | undefined,
  ) => {
    const placeholder = entry === undefined ? (
      <>
        <span className="sr-only">{t("common.loading")}</span>
        <TextSkeleton width="4.5rem" label="" />
      </>
    ) : (
      "—"
    );
    const gbp = entry?.total_return_gbp ?? null;
    const pct = entry?.total_return_pct ?? null;
    const color = changeColor(gbp ?? pct);
    return (
      <>
        {!relativeViewEnabled && (
          <td className={`${tableStyles.cell} ${tableStyles.right}`} style={{ color }}>
            {gbp === null ? placeholder : reporting.format(gbp)}
          </td>
        )}
        <td className={`${tableStyles.cell} ${tableStyles.right}`} style={{ color }}>
          {pct === null ? placeholder : percent(pct * 100)}
        </td>
      </>
    );
  };

  // Collision- and edge-aware inline labels for the type pie (#10313).
  const typePieLabels = createPieLabelRenderers(
    typeRows.map((row) => row.value),
    (props) => {
      const { name, percent: slicePercent } = props;
      const labelName = typeof name === "string" ? name : name != null ? String(name) : "";
      return `${labelName} ${percent((slicePercent ?? 0) * 100)}`;
    },
  );

  const pricingDate = portfolio?.as_of
    ? formatDateISO(new Date(portfolio.as_of))
    : null;
  const dateInputValue = asOfOverride ?? (pricingDate ?? "");
  const todayIso = formatDateISO(new Date());
  const showResetDate = Boolean(asOfOverride);
  const dateInputId = `group-pricing-date-${slug || "group"}`;

  // Each of these is purely a visual placeholder -- the single LoadingStatus
  // rendered at the top of the loading state below is the one screen-reader
  // announcement for the whole page, so the individual skeleton pieces here
  // carry a blank label instead of each re-announcing the same sentence.
  const kpiTilesSkeleton = (
    <div
      className="grid grid-cols-2 gap-4 p-4 mb-4 bg-gray-900 border border-gray-700 rounded sm:grid-cols-3 md:grid-cols-5"
      aria-hidden="true"
    >
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} className="flex flex-col">
          <TextSkeleton width="4rem" label="" />
        </div>
      ))}
    </div>
  );

  const ownerTableSkeleton = (
    <div
      className={tableStyles.scrollContainer}
      style={{ marginBottom: "1rem" }}
      aria-hidden="true"
    >
      <table className={tableStyles.table}>
        <tbody>
          <TableRowsSkeleton
            rows={4}
            colSpan={7}
            label=""
            cellClassName={tableStyles.cell}
          />
        </tbody>
      </table>
    </div>
  );

  const holdingsTableSkeleton = (
    <div className={tableStyles.scrollContainer} aria-hidden="true">
      <table className={tableStyles.table}>
        <tbody>
          <TableRowsSkeleton
            rows={6}
            colSpan={8}
            label=""
            cellClassName={tableStyles.cell}
          />
        </tbody>
      </table>
    </div>
  );

  // Loads on its own, after the page, so the Dashboard never waits on the
  // forecast (#12071). Every figure in it is £, so not in relative view. It
  // comes before the day's change (#12126), and in the simple view before
  // everything else, so later cards cannot push it down (#12190).
  const planStatus = !relativeViewEnabled && !activeAccountType && pensionPageEnabled && (
    <Suspense fallback={null}>
      <div style={{ margin: "1rem 0" }}>
        <DashboardPlanStatus portfolioAccounts={portfolio?.accounts} />
      </div>
    </Suspense>
  );
  // The simple view has no view controls, except to undo one already in force.
  const showDatePicker = !simpleView || Boolean(asOfOverride);
  const showRelativeToggle = !simpleView || relativeViewEnabled;

  return (
    <>
    {!simpleView && notices}
    <div style={{ marginTop: "1rem" }}>
      {simpleView && planStatus}
      {simpleView && notices}
      <FirstRunHelpBanner owners={ownersPending ? null : owners} />
      {/* Fetches only once the portfolio has loaded, never before first paint (#7835). */}
      {isAllPositions && !asOfOverride && (
        <SinceLastVisitDigest slug={slug} accounts={portfolio?.accounts ?? null} />
      )}
      <div
        className="flex-wrap-row"
        style={{
          justifyContent: "space-between",
          alignItems: "flex-end",
          gap: "1rem",
        }}
      >
        <div>
          {portfolioLoading ? (
            <h1 aria-hidden="true">
              <TextSkeleton width="10rem" label="" />
            </h1>
          ) : (
            <h1>{getGroupDisplayName(slug, portfolio.name, t)}</h1>
          )}
          {pricingDate && (
            <PricingAsOf
              pricingDate={pricingDate}
              historical={Boolean(asOfOverride)}
              onRefreshed={refetchPortfolio}
            />
          )}
          {/* The price date is the line above; this only dates today's change. */}
          <PriceTimeNote liveTime={liveQuoteTime} />
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            gap: "0.75rem",
          }}
        >
          {showDatePicker && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-end",
              gap: "0.25rem",
            }}
          >
            <label
              htmlFor={dateInputId}
              style={{ fontSize: "0.75rem", color: "var(--summary-card-label)" }}
            >
              {t("group.pricingDatePickerLabel")}
            </label>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
              }}
            >
              <input
                id={dateInputId}
                type="date"
                value={dateInputValue}
                max={todayIso}
                onChange={handleDateChange}
                disabled={loading}
                style={{
                  backgroundColor: "var(--input-bg)",
                  border: "1px solid var(--input-border)",
                  borderRadius: "4px",
                  color: "var(--input-text)",
                  padding: "0.25rem 0.5rem",
                  fontSize: "0.85rem",
                }}
              />
              {showResetDate && (
                <button
                  type="button"
                  onClick={handleResetDate}
                  style={{
                    background: "none",
                    border: "none",
                    color: "#66aaff",
                    cursor: "pointer",
                    fontSize: "0.75rem",
                    textDecoration: "underline",
                    padding: 0,
                  }}
                >
                  {t("group.resetPricingDate")}
                </button>
              )}
            </div>
          </div>
          )}
          <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
            {!simpleView && <WorkspaceTabsInlineToggle />}
            {showRelativeToggle && <RelativeViewToggle />}
          </div>
        </div>
      </div>

      {portfolioLoading && (
        <LoadingStatus label={loadingLabel}>
          <p
            aria-hidden="true"
            style={{ color: "var(--summary-card-label)", fontSize: "0.85rem", margin: "0 0 0.75rem" }}
          >
            {loadingLabel}
          </p>
        </LoadingStatus>
      )}

      {portfolioLoading && kpiTilesSkeleton}

      {!simpleView && planStatus}

      {!portfolioLoading && !relativeViewEnabled && hasFilteredAccounts && (
        <>
          {portfolioSentence && (
            <p data-testid="portfolio-sentence" style={{ fontSize: "1.1rem", margin: "1rem 0 0" }}>
              {portfolioSentence}
            </p>
          )}
          {/* Only where the plan status is shown, and only with a day move. */}
          {portfolioSentence && !activeAccountType && pensionPageEnabled && dayMove(dayInput) && (
            <p data-testid="portfolio-day-context" style={{ fontSize: "0.85rem", margin: "0.25rem 0 0" }}>
              {t("portfolioSentence.dayContext")}
            </p>
          )}
          <PortfolioSummary totals={totals} gain={gain} />
          {/* Optional, off by default; only for the whole of an owner or group,
              since an account filter narrows the investments but not the house. */}
          {!activeAccountType && (
            <PropertyEquitySummary owners={propertyOwners} investmentsGbp={totals.totalValue} />
          )}
          <CostBasisChecklist accounts={filteredAccounts} onImported={refetchPortfolio} />
        </>
      )}

      {!portfolioLoading && !relativeViewEnabled && hasFilteredAccounts && (
        <FundChargesSummary
          charges={fundCharges}
          allInCost={allInCost.part}
          allInAccounts={allInCost.accounts}
          window={allInCostData?.window}
          scope={[activeOwner, activeAccountType].filter(Boolean).join(" / ")}
          owner={activeOwner ?? undefined}
        />
      )}

      {!portfolioLoading && isAllPositions && enableAdvancedAnalytics && (
        <div
          className="flex-wrap-row"
          style={{
            gap: "2rem",
            marginBottom: "1rem",
            padding: "0.75rem 1rem",
            backgroundColor: "var(--summary-card-bg)",
            border: "1px solid var(--summary-card-border)",
            borderRadius: "6px",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
            }}
          >
            <BadgeCheck size={16} />
            <div>
              <div style={{ fontSize: "0.9rem", color: "var(--summary-card-label)" }}>
                {t("dashboard.alphaVsBenchmark")}
              </div>
              <div style={{ fontSize: "1.2rem", fontWeight: "bold" }}>
                <FractionMetric value={alpha} range={RETURN_RANGE} testId="group-metric-alpha" />
              </div>
            </div>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
            }}
          >
            <LineChart size={16} />
            <div>
              <div style={{ fontSize: "0.9rem", color: "var(--summary-card-label)" }}>
                {t("dashboard.trackingError")}
              </div>
              <div style={{ fontSize: "1.2rem", fontWeight: "bold" }}>
                <FractionMetric
                  value={trackingError}
                  range={TRACKING_ERROR_RANGE}
                  testId="group-metric-tracking-error"
                />
              </div>
            </div>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
            }}
          >
            <Shield size={16} />
            <div>
              <div
                style={{ fontSize: "0.9rem", color: "var(--summary-card-label)" }}
                title={t("dashboard.maxDrawdownHelp")}
              >
                {t("dashboard.maxDrawdown")}
              </div>
              <div style={{ fontSize: "1.2rem", fontWeight: "bold" }}>
                <FractionMetric
                  value={maxDrawdown}
                  range={DRAWDOWN_RANGE}
                  testId="group-metric-max-drawdown"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {!portfolioLoading && isAllPositions && enableAdvancedAnalytics && (
        <div style={{ marginBottom: "1rem" }}>
          <GlossaryLink
            to="/metrics-explained"
            style={{
              color: "#60a5fa",
              fontSize: "0.85rem",
              textDecoration: "underline",
            }}
          >
            {t("dashboard.metricsExplanationLink")}
          </GlossaryLink>
        </div>
      )}

      {!portfolioLoading && isAllPositions && enableAdvancedAnalytics && failedMetrics.length > 0 && (
        <p
          data-testid="group-metrics-unavailable-warning"
          style={{ fontSize: "0.85rem", color: "#facc15", marginBottom: "0.75rem" }}
        >
          {t("dashboard.performanceMetricsUnavailable", {
            metrics: failedMetrics.map((key) => t(GROUP_BENCHMARK_METRIC_LABEL_KEYS[key])).join(", "),
          })}{" "}
          <button
            type="button"
            onClick={retryFailedMetrics}
            disabled={retryingMetrics}
            aria-busy={retryingMetrics}
            data-testid="group-metrics-retry"
            style={{
              fontSize: "0.85rem",
              color: "#60a5fa",
              background: "transparent",
              border: "none",
              padding: 0,
              cursor: retryingMetrics ? "progress" : "pointer",
              textDecoration: "underline",
            }}
          >
            {t("common.retry")}
          </button>
        </p>
      )}

      {!portfolioLoading && typeRows.length > 0 && (
        <div style={{ width: "100%", height: 240, margin: "1rem 0" }}>
          <ResponsiveContainer
            width="100%"
            height="100%"
            minWidth={1}
            minHeight={1}
            initialDimension={TYPE_CHART_INITIAL_DIMENSION}
          >
            <PieChart>
              <Pie
                dataKey="value"
                data={typeRows}
                labelLine={showInlinePieLabels && typePieLabels.labelLine}
                label={showInlinePieLabels && typePieLabels.label}
              >
                {typeRows.map((_, idx) => (
                  <Cell
                    key={`cell-${idx}`}
                    fill={PIE_COLORS[idx % PIE_COLORS.length]}
                  />
                ))}
              </Pie>
              <Tooltip
                formatter={(v, n) => [
                  reporting.format(v as number | undefined),
                  (n as string | undefined) ?? "",
                ]}
              />
              <Legend />
            </PieChart>
          </ResponsiveContainer>
        </div>
      )}

      {enableAdvancedAnalytics &&
        (sectorContrib?.length || (isAllPositions && regionContrib?.length)) && (
        <section style={{ width: "100%", margin: "1rem 0" }}>
          <div style={{ marginBottom: "0.5rem" }}>
            <button
              onClick={() => setContribTab("sector")}
              disabled={activeContribTab === "sector"}
              style={{ marginRight: "0.5rem" }}
            >
              {t("group.contribSector")}
            </button>
            {isAllPositions && (
              <button
                onClick={() => setContribTab("region")}
                disabled={activeContribTab === "region"}
              >
                {t("group.contribRegion")}
              </button>
            )}
            <Link
              to={allocationPath}
              style={{ color: "#60a5fa", fontSize: "0.85rem", marginLeft: "1rem" }}
            >
              {t(`allocation.viewAllocationBy.${activeContribTab}`)}
            </Link>
          </div>
          <p style={{ color: "var(--summary-card-label)", fontSize: "0.85rem", margin: "0 0 0.5rem" }}>
            {t("allocation.contributionDescription")}
          </p>
          <div style={{ width: "100%", height: contribChartHeight(contribRows.length) }}>
            <ResponsiveContainer
              width="100%"
              height="100%"
              minWidth={1}
              minHeight={1}
              initialDimension={CONTRIBUTION_CHART_INITIAL_DIMENSION}
            >
              <BarChart data={contribRows} layout="vertical" margin={{ left: 8, right: 16 }}>
                <XAxis
                  type="number"
                  tickFormatter={
                    relativeViewEnabled ? (v: number) => percent(v, 1) : (v: number) => wholeNumber(v)
                  }
                  tick={{ fill: "var(--surface-muted-color)", fontSize: 12 }}
                />
                <YAxis
                  type="category"
                  dataKey={activeContribTab === "sector" ? "sector" : "region"}
                  width="auto"
                  interval={0}
                  tick={{ fill: "var(--surface-card-color)", fontSize: 12 }}
                />
                <Tooltip
                  formatter={(v) => [
                    relativeViewEnabled
                      ? percent(v as number | undefined, 2)
                      : reporting.format(v as number | undefined),
                    t("group.contribTooltipLabel"),
                  ]}
                  cursor={{ fill: "rgba(128, 128, 128, 0.15)" }}
                  contentStyle={{
                    backgroundColor: "var(--surface-card-bg)",
                    border: "1px solid var(--surface-card-border)",
                    color: "var(--surface-card-color)",
                  }}
                  itemStyle={{ color: "var(--surface-card-color)" }}
                  labelStyle={{ color: "var(--surface-card-color)", fontWeight: 600 }}
                />
                <Bar dataKey={contribValueKey} barSize={18}>
                  {contribRows.map((row, idx) => (
                    <Cell
                      key={`cell-bar-${idx}`}
                      fill={row.gain_gbp >= 0 ? "var(--gain-positive)" : "var(--gain-negative)"}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

      {isAllPositions && enableAdvancedAnalytics && <TopMoversSummary slug={slug} />}

      {portfolioLoading && ownerTableSkeleton}

      {!portfolioLoading && ownerRows.length > 0 && (
        <IndexRowsToggle checked={showIndexRows} onChange={setShowIndexRows} />
      )}
      {!portfolioLoading && !relativeViewEnabled && negativeValue < 0 && (
        <p
          data-testid="negative-value-note"
          style={{ color: "var(--surface-muted-color)", fontSize: "0.85rem", margin: "0 0 0.5rem" }}
        >
          {t("group.ownerTable.negativeValueNote", {
            amount: reporting.format(negativeValue),
          })}
        </p>
      )}
      {!portfolioLoading && ownerRows.length > 0 && (
        <div className={tableStyles.scrollContainer} style={{ marginBottom: "1rem" }}>
          <table className={tableStyles.table}>
          <thead>
            <tr>
              <th className={tableStyles.cell}>{t("owner.label")}</th>
              <th className={`${tableStyles.cell} ${tableStyles.right}`}>
                {relativeViewEnabled
                  ? t("group.ownerTable.portfolioPct")
                  : t("group.ownerTable.totalValue")}
              </th>
              <th className={`${tableStyles.cell} ${tableStyles.right}`}>
                {relativeViewEnabled
                  ? t("group.ownerTable.stockPct")
                  : t("group.ownerTable.stockValue")}
              </th>
              <th className={`${tableStyles.cell} ${tableStyles.right}`}>
                {relativeViewEnabled
                  ? t("group.ownerTable.cashPct")
                  : t("group.ownerTable.cashValue")}
              </th>
              {!relativeViewEnabled && (
                <th className={`${tableStyles.cell} ${tableStyles.right}`}>
                  {t("group.ownerTable.dayChange")}
                </th>
              )}
              <th className={`${tableStyles.cell} ${tableStyles.right}`}>
                {t("group.ownerTable.dayChangePct")}
              </th>
              {PERIOD_CHANGES.map(({ key }) => (
                <th
                  key={key}
                  className={`${tableStyles.cell} ${tableStyles.right}`}
                >
                  {t(`group.ownerTable.change_${key}`)}
                  <InfoTip
                    label={t("group.ownerTable.periodChangeInfoLabel")}
                    to="/metrics-explained"
                  >
                    {t("group.ownerTable.periodChangeHelp")}
                  </InfoTip>
                </th>
              ))}
              {TOTAL_RETURN_WINDOWS.map(({ key }) => (
                <Fragment key={key}>
                  {!relativeViewEnabled && (
                    <th
                      className={`${tableStyles.cell} ${tableStyles.right}`}
                    >
                      {t(`group.ownerTable.totalReturn_${key}`)}
                      <TotalReturnInfo windowKey={key} />
                    </th>
                  )}
                  <th
                    className={`${tableStyles.cell} ${tableStyles.right}`}
                  >
                    {t(`group.ownerTable.totalReturnPct_${key}`)}
                    <TotalReturnInfo windowKey={key} />
                  </th>
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {ownerRows.map((row) => {
              const hasAccounts = row.accounts.length > 0;
              const isExpanded = hasAccounts && expandedOwners.has(row.owner);
              return (
                <Fragment key={row.owner}>
                  <tr
                    onClick={() => hasAccounts && toggleOwnerExpansion(row.owner)}
                    className={hasAccounts ? tableStyles.clickable : undefined}
                  >
                    <td className={tableStyles.cell}>
                      {hasAccounts && (
                        <span style={{ marginRight: "0.5rem" }}>
                          {isExpanded ? "▾" : "▸"}
                        </span>
                      )}
                      {row.ownerDisplay}
                    </td>
                  <td className={`${tableStyles.cell} ${tableStyles.right}`}>
                    {relativeViewEnabled
                      ? percent(row.valuePct)
                      : reporting.format(row.value)}
                  </td>
                  <td className={`${tableStyles.cell} ${tableStyles.right}`}>
                    {relativeViewEnabled
                      ? percent(row.stockPct)
                      : reporting.format(row.stock)}
                  </td>
                  <td className={`${tableStyles.cell} ${tableStyles.right}`}>
                    {relativeViewEnabled
                      ? percent(row.cashPct)
                      : renderCash(row.cash)}
                  </td>
                  {!relativeViewEnabled && (
                    <td
                      className={`${tableStyles.cell} ${tableStyles.right}`}
                      style={{
                        color: row.dayChange >= 0 ? "var(--gain-positive)" : "var(--gain-negative)",
                        }}
                      >
                        {reporting.format(row.dayChange)}
                      </td>
                    )}
                    <td
                      className={`${tableStyles.cell} ${tableStyles.right}`}
                      style={{
                        color: row.dayChange >= 0 ? "var(--gain-positive)" : "var(--gain-negative)",
                      }}
                    >
                      {percent(row.dayChangePct)}
                    </td>
                    {renderPeriodCells(row.periodChanges)}
                    {TOTAL_RETURN_WINDOWS.map(({ key }) => (
                      <Fragment key={key}>
                        {renderTotalReturnCells(totalReturns[row.owner]?.[key])}
                      </Fragment>
                    ))}
                  </tr>
                  {isExpanded &&
                    row.accounts.map((acct) => (
                      <tr key={acct.key}>
                        <td
                          className={tableStyles.cell}
                          style={{ paddingLeft: "1.75rem", fontSize: "0.9rem" }}
                        >
                          {accountsPageEnabled && acct.accountType && acct.owner ? (
                            <Link to={accountPagePath(acct.owner, acct.accountType)}>{acct.label}</Link>
                          ) : (
                            acct.label
                          )}
                        </td>
                    <td className={`${tableStyles.cell} ${tableStyles.right}`}>
                      {relativeViewEnabled
                        ? percent(acct.valuePct)
                        : reporting.format(acct.value)}
                    </td>
                    <td className={`${tableStyles.cell} ${tableStyles.right}`}>
                      {relativeViewEnabled
                        ? percent(acct.stockPct)
                        : reporting.format(acct.stock)}
                    </td>
                    <td className={`${tableStyles.cell} ${tableStyles.right}`}>
                      {relativeViewEnabled
                        ? percent(acct.cashPct)
                        : renderCash(acct.cash)}
                    </td>
                    {!relativeViewEnabled && (
                      <td
                        className={`${tableStyles.cell} ${tableStyles.right}`}
                        style={{
                          color: acct.dayChange >= 0 ? "var(--gain-positive)" : "var(--gain-negative)",
                            }}
                          >
                            {reporting.format(acct.dayChange)}
                          </td>
                        )}
                        <td
                          className={`${tableStyles.cell} ${tableStyles.right}`}
                          style={{
                            color: acct.dayChange >= 0 ? "var(--gain-positive)" : "var(--gain-negative)",
                          }}
                        >
                          {percent(acct.dayChangePct)}
                        </td>
                        {renderPeriodCells(acct.periodChanges)}
                        {TOTAL_RETURN_WINDOWS.map(({ key, days }) => (
                          <Fragment key={key}>
                            {renderTotalReturnCells(accountTotalReturn(row.owner, acct.accountType, days))}
                          </Fragment>
                        ))}
                      </tr>
                    ))}
                </Fragment>
              );
            })}
            {showIndexRows && <IndexBenchmarkRows relativeViewEnabled={relativeViewEnabled} />}
          </tbody>
          </table>
        </div>
      )}

      {!portfolioLoading && (
        <Suspense fallback={null}>
          <DataFreshness
            accounts={portfolio.accounts}
            owner={activeOwner}
            accountType={activeAccountType}
            ownerName={(owner) => getOwnerDisplayName(ownerLookup, owner, owner)}
          />
        </Suspense>
      )}

      {portfolioLoading && holdingsTableSkeleton}

      {!portfolioLoading && (
        <OwnerAccountTabs
          ownerTabs={ownerTabs}
          activeOwner={activeOwner}
          activeAccountType={activeAccountType}
          onOwnerChange={(owner) => handleOwnerChange(owner)}
          onAccountTypeChange={(type) => handleAccountTypeChange(type)}
        />
      )}

      {!portfolioLoading && !familyMvpEnabled && (
        <fieldset
          style={{
            display: "flex",
            gap: "0.75rem",
            marginBottom: "1rem",
            border: 0,
            padding: 0,
          }}
        >
          <legend className="sr-only">{t("holdingsTable.displayMode.label")}</legend>
          {(["rollup", "flat", "category", "sector"] as const).map((mode) => (
            <label key={mode}>
              <input
                type="radio"
                name="group-holdings-display-mode"
                value={mode}
                checked={displayMode === mode}
                onChange={() => setRequestedDisplayMode(mode)}
              />{" "}
              {t(`holdingsTable.displayMode.${mode}`)}
            </label>
          ))}
        </fieldset>
      )}
      {!portfolioLoading && activeOwner && portfolio && (
        <OwnerPortfolioActions
          owner={activeOwner}
          asOf={portfolio.as_of}
          accounts={filteredAccounts}
          activeAccountType={activeAccountType}
          onDateChange={setAsOfOverride}
          portfolioValue={ownerPortfolioValue}
          onMutated={() => {
            refetchPortfolio();
            setInstrumentRefreshVersion((version) => version + 1);
          }}
        />
      )}

      {!portfolioLoading && instrumentError && (
        <p style={{ color: "red" }}>
          {t("common.error")}: {instrumentError.message}
        </p>
      )}
      {!portfolioLoading && hasFilteredAccounts && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-start",
            width: "100%",
          }}
        >
          {portfolioInsight && (
            <div
              role="alert"
              style={{
                marginBottom: "0.75rem",
                padding: "0.5rem 0.75rem",
                borderRadius: "6px",
                border: "1px solid #b45309",
                backgroundColor: "rgba(217, 119, 6, 0.15)",
                color: "#fbbf24",
                fontSize: "0.9rem",
                fontWeight: 500,
              }}
            >
              {portfolioInsight.message}
            </div>
          )}
          <HoldingsTable
            holdings={tableRows}
            showTrailingChanges={!familyMvpEnabled}
            rollupMode={displayMode !== "flat"}
            showAccount={showAccount}
            groupingMode={
              displayMode === "category" || displayMode === "sector" ? displayMode : "flat"
            }
            categoryDefinitions={groupDefinitions}
            onSelectInstrument={selectInstrument}
            selectedTicker={selectedInstrument?.ticker}
            liveQuotes={liveQuotes}
            sleeveControl={displayMode === "flat" ? sleeveControl : undefined}
          />
          {displayMode !== "flat" && instrumentLoading && !instrumentRows && (
            <p style={{ marginTop: "0.5rem" }}>
              <TextSkeleton
                width="12rem"
                label={t("group.loadingHoldingsDetail")}
              />
            </p>
          )}
          {selectedInstrument && (
            <InstrumentDetail
              ticker={selectedInstrument.ticker}
              name={selectedInstrument.name}
              instrument_type={selectedInstrument.instrumentType}
              resolveOwnerName={(owner) =>
                getOwnerDisplayName(ownerLookup, owner, owner)
              }
              onClose={clearSelectedInstrument}
            />
          )}
        </div>
      )}
    </div>
    </>
  );
}

export default GroupPortfolioView;

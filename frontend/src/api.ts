/* src/lib/api.ts ----------------------------------------------------- */

import type { CashDragAccess, CashDragReport } from "./lib/cashDrag";
import type { AccountInput } from "./utils/accountInputs";
import type { AllowanceMap } from "./utils/allowanceTotals";
import type {
  Account,
  IsaKind,
  Provider,
  GroupPortfolio,
  GroupSummary,
  FxReturnSplit,
  InstrumentDetail,
  InstrumentDetailMini,
  InstrumentSummary,
  OwnerSummary,
  Portfolio,
  PerformancePoint,
  PerformanceResponse,
  ValueAtRiskResponse,
  VarBreakdown,
  VarScenario,
  VarBreakdownResponse,
  AlphaResponse,
  TrackingErrorResponse,
  UnconvertedHolding,
  MaxDrawdownResponse,
  FxAttributionResponse,
  ReturnComparisonResponse,
  Transaction,
  TransactionWithCompliance,
  Alert,
  BenchmarkRiskReturn,
  GroupRiskReturn,
  PriceEntry,
  ScreenerResult,
  ScreenerRiskReturn,
  InstrumentValuation,
  InstrumentTechnicals,
  InstrumentCreditRisk,
  VirtualPortfolio,
  CustomQuery,
  SavedQuery,
  QuoteRow,
  TradingSignal,
  TradingAgentSettings,
  TradingPageData,
  TradingSignalsReport,
  TrendWatchReport,
  OpportunityEntry,
  ComplianceResult,
  MoverRow,
  TimeseriesSummary,
  ScenarioResult,
  FxScenarioResult,
  ScenarioEvent,
  NewCashPlan,
  AllocationPolicy,
  ActiveStrategy,
  Strategy,
  StrategyInput,
  StrategyList,
  StrategyRiskReturn,
  StrategyStressResult,
  SavedScenario,
  SavedScenarioHolding,
  Sleeve,
  SleeveInput,
  SleeveList,
  InvestmentPlan,
  CashDeploymentRun,
  CashDeploymentSchedule,
  CashDeploymentScheduleInput,
  InvestmentPlanResponse,
  DecisionDraft,
  DecisionExpectation,
  DecisionJournalEntry,
  DecisionJournalResponse,
  UnloggedChange,
  PlanBrief,
  PlanBriefSummary,
  RebalancePlan,
  QuestResponse,
  TrailResponse,
  SectorContribution,
  RegionContribution,
  CurrencyContribution,
  LookThroughExposure,
  AllInCost,
  OwnerTotalReturn,
  PeriodGainFields,
  AccountTotalReturns,
  FundUpkeepProposal,
  InstrumentAllocation,
  InstrumentAllocationRefresh,
  InstrumentIndirectExposure,
  UserConfig,
  InstrumentMetadata,
  InstrumentGroupDefinition,
  ApprovalsResponse,
  NewsItem,
  Nudge,
  HoldingValue,
  MarketOverview,
  IndexSummary,
  MarketIndexes,
  MarketPeriod,
  RegionSectors,
  SectorDetail,
  SectorRegion,
  AnalyticsEventPayload,
  AnalyticsFunnelSummary,
  AnalyticsSource,
  DataQualityTimeseriesResponse,
  DataExplorerDirectory,
  DataExplorerFile,
} from "./types";
import type { TradingCostReport } from "./tradingCostTypes";
import {
  configContractSchema,
  groupPortfolioContractSchema,
  groupsContractSchema,
  ownersContractSchema,
  portfolioContractSchema,
  transactionsContractSchema,
  dataQualityTimeseriesContractSchema,
  dataQualityIssuesContractSchema,
  dataQualityAuditContractSchema,
  awsCostsContractSchema,
} from "./contracts/apiContracts";
import { clearFetchCache } from "./utils/fetchCache";
import { emitAuthChange } from "./authEvents";
import type { WatchlistsState } from "./lib/watchlistStore";
import type { GoalDetail } from "./lib/goalProgress";

const cleanOptionalString = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};

const validateApiBase = (url: string): string => {
  const trimmed = url.trim();
  if (!trimmed) {
    throw new Error("API base URL cannot be empty");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid API base URL: ${trimmed}`);
  }
  if (!/^https?:$/.test(parsed.protocol)) {
    throw new Error(`API base URL must use http or https protocol, got: ${parsed.protocol}`);
  }
  const cleaned = trimmed.replace(/\/+$/, "");
  return cleaned;
};

/* ------------------------------------------------------------------ */
/* Base URL – can be overridden at runtime via /config.json.          */
/* ------------------------------------------------------------------ */
export const DEFAULT_API_BASE =
  import.meta.env.VITE_ALLOTMINT_API_BASE ??
  import.meta.env.VITE_API_URL ??
  "http://localhost:6468";

// Validate at startup so a misconfigured URL surfaces immediately (CWE-918 fix).
// The inner IIFE keeps the try/catch scoped while still producing an exported binding.
// `let` (not `const`) because setApiBase() may reassign it at runtime.
export let API_BASE: string = (() => {
  try {
    return validateApiBase(DEFAULT_API_BASE);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to initialize API base URL: ${msg}`, { cause: err });
  }
})();

// Surface which backend this instance is talking to, so it's obvious in the
// browser console when running multiple local frontend/backend pairs (#5760).
if (import.meta.env.DEV) {
  console.info(`[allotmint] Connecting to backend at ${API_BASE}`);
}

export const getApiBase = () => API_BASE;

export const setApiBase = (value: string | null | undefined) => {
  if (!value) return;
  try {
    API_BASE = validateApiBase(value);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to set API base URL: ${msg}`, { cause: err });
  }
};

export type StorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

const TRANSIENT_HTTP_STATUSES = new Set([502, 503, 504]);
const DEFAULT_TRANSIENT_RETRY_DELAYS_MS = [250, 750];

// Bounds how long any authenticated request is allowed to hang with no
// response before it is aborted and surfaced as an error. Without this, a
// backend that accepts a connection but never replies (no status, no
// failure) leaves callers awaiting a promise that never settles, so
// page-level hooks like useFetch/useFetchWithRetry stay in `loading` forever
// with no error/timeout ever shown to the user (issue #7074). This mirrors
// the bounded-retry + explicit-error-state pattern already used for the
// /config bootstrap fetch in main.tsx (see MAX_CONFIG_FETCH_ATTEMPTS, #5073).
export const DEFAULT_FETCH_TIMEOUT_MS = 30000;

const wait = (delayMs: number) =>
  new Promise<void>((resolve) => globalThis.setTimeout(resolve, delayMs));

const isSafeRequest = (init: RequestInit) =>
  !init.method || ["GET", "HEAD", "OPTIONS"].includes(init.method.toUpperCase());

// Combines an optional caller-supplied AbortSignal (e.g. "cancel on unmount")
// with an internal timeout so a request is aborted if either fires. Returns
// the merged signal plus a `cleanup` to call once the request settles (to
// clear the timer and detach listeners) and a `timedOut` flag that is only
// true when *our* timeout fired, so callers can tell a deliberate
// caller-initiated cancellation apart from a stalled-request timeout.
function withTimeoutSignal(externalSignal: AbortSignal | undefined, timeoutMs: number) {
  const controller = new AbortController();
  const timedOut = { current: false };

  if (externalSignal?.aborted) {
    controller.abort(externalSignal.reason);
  }

  const timeoutId = globalThis.setTimeout(() => {
    timedOut.current = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  externalSignal?.addEventListener("abort", onExternalAbort);

  const cleanup = () => {
    globalThis.clearTimeout(timeoutId);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  };

  return { signal: controller.signal, cleanup, timedOut };
}

// Retries only on transient HTTP status codes (502/503/504), not on thrown/rejected
// fetch calls — a network-level exception (offline, CORS, DNS) isn't fixed by
// retrying, and swallowing it here would hide real errors from callers.
async function fetchWithTransientRetry(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  retryDelaysMs: readonly number[],
): Promise<Response> {
  let response = await fetchImpl(url, init);
  for (
    let attempt = 0;
    attempt < retryDelaysMs.length && TRANSIENT_HTTP_STATUSES.has(response.status);
    attempt += 1
  ) {
    await wait(retryDelaysMs[attempt]);
    response = await fetchImpl(url, init);
  }
  return response;
}

const defaultGetCsrfToken = () =>
  typeof document === "undefined"
    ? null
    : document.cookie
        .split("; ")
        .find((row) => row.startsWith("csrftoken="))
        ?.split("=")[1] || null;

/**
 * Dispatched on `window` whenever an API call receives HTTP 401. A stored
 * auth token (Cognito ID token or backend JWT) can go stale independently of
 * the app's in-memory auth state — e.g. localStorage persists it past the
 * ~1h Cognito ID token lifetime, or past a Cognito session that sessionStorage
 * already dropped on tab close. Listening for this event lets the app clear
 * the stale credential and re-show the login screen instead of retrying the
 * same rejected token forever.
 */
export const UNAUTHORIZED_EVENT = "allotmint:unauthorized";

export function createClient(
  base: string | (() => string),
  token: string | null = null,
  fetchImpl: typeof fetch = fetch,
  opts: {
    getCsrfToken?: () => string | null;
    storage?: StorageLike;
    transientRetryDelaysMs?: readonly number[];
    fetchTimeoutMs?: number;
  } = {},
) {
  const resolveBase = () => (typeof base === "function" ? base() : base);
  let authToken = token;
  const getCsrfToken = opts.getCsrfToken ?? defaultGetCsrfToken;
  const storage = opts.storage;
  const transientRetryDelaysMs =
    opts.transientRetryDelaysMs ?? DEFAULT_TRANSIENT_RETRY_DELAYS_MS;
  const fetchTimeoutMs = opts.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const TOKEN_STORAGE_KEY = "authToken";

  const setAuthToken = (t: string | null) => {
    // Every login, logout and demo-session entry lands here, so this is the one
    // place that sees an identity change. The cached responses below outlive a
    // logout otherwise: the local-dev and demo logout paths in main.tsx finish
    // with `navigate('/')`, a client-side transition that leaves module state
    // intact, so the next person to sign in on that tab would be served the
    // previous user's portfolio, holdings and compliance data from cache. Only
    // the Cognito hosted-UI path does a real browser redirect.
    //
    // Guarded on an actual change so a token refresh for the same user (which
    // re-sets an identical value) does not throw the cache away for nothing.
    const previousToken = authToken;
    if (t !== previousToken) {
      clearFetchCache();
      clearGroupInstrumentCache();
    }
    authToken = t;
    if (storage) {
      if (t) storage.setItem(TOKEN_STORAGE_KEY, t);
      else storage.removeItem(TOKEN_STORAGE_KEY);
    }
    // Per-user state outside the API client (e.g. the chat conversation)
    // reacts through authEvents, emitted once the new token is in place.
    if (t !== previousToken) emitAuthChange({ previousToken, nextToken: t });
  };

  const getStoredAuthToken = () => storage?.getItem(TOKEN_STORAGE_KEY) ?? null;

  async function login(idToken: string): Promise<string> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const csrf = getCsrfToken();
    if (csrf) headers["X-CSRFToken"] = csrf;
    const res = await fetchImpl(`${resolveBase()}/token`, {
      method: "POST",
      headers,
      credentials: "include",
      body: JSON.stringify({ id_token: idToken }),
    });
    if (!res.ok) {
      throw new Error("Login failed");
    }
    const data = (await res.json()) as { access_token: string };
    setAuthToken(data.access_token);
    return data.access_token;
  }

  function logout() {
    setAuthToken(null);
    (globalThis as any).google?.accounts?.id?.disableAutoSelect?.();
  }

  // Builds and sends an authenticated request: resolves relative paths against
  // the configured base, applies the CWE-918 client-side-request-forgery
  // guards (origin + path-prefix checks), attaches the Cognito bearer token
  // and CSRF header, and on a non-2xx response dispatches UNAUTHORIZED_EVENT
  // for 401s and throws an Error carrying the backend's `detail` message when
  // available. Returns the raw `Response` on success so callers can parse the
  // body however is appropriate (JSON via fetchJson, plain text via
  // fetchText, etc.) without duplicating this security-sensitive logic.
  async function sendAuthenticated(
    url: string,
    init: RequestInit = {},
    timeoutMs: number = fetchTimeoutMs,
  ): Promise<Response> {
    // Support relative paths by resolving against the provided base URL.
    const resolvedBase = resolveBase();
    // Validate the base eagerly so a mis-configured API_BASE surfaces as a clear error
    // rather than a confusing TypeError deep in the guard below (CodeQL CWE-918 fix).
    let baseOrigin: string;
    try {
      baseOrigin = new URL(resolvedBase).origin;
    } catch {
      throw new Error(`API base is not a valid absolute URL: ${resolvedBase}`);
    }
    let fullUrl = url;
    try {
      // Throws for relative paths in Node/undici; succeeds for absolute URLs.
      new URL(url);
    } catch {
      fullUrl = url.startsWith("/") ? `${resolvedBase}${url}` : `${resolvedBase}/${url}`;
    }
    // Guard against client-side request forgery (CodeQL js/client-side-request-forgery, CWE-918).
    // Layer 1: origin check.
    const parsedFull = new URL(fullUrl);
    if (parsedFull.origin !== baseOrigin) {
      throw new Error(`Blocked request to unexpected host: ${parsedFull.origin}`);
    }
    // Layer 2: path-prefix check — blocks same-origin open-redirect abuse.
    // Compare pathnames so query strings and fragments at the base URL are not falsely rejected.
    const allowedPrefix = resolvedBase.replace(/\/+$/, "");
    const allowedPathPrefix = new URL(allowedPrefix).pathname.replace(/\/+$/, "");
    const requestPath = parsedFull.pathname;
    if (
      !requestPath.startsWith(`${allowedPathPrefix}/`) &&
      requestPath !== allowedPathPrefix
    ) {
      throw new Error(
        `Blocked request: ${parsedFull.href} does not start with configured API base`,
      );
    }
    // Build the request URL from the trusted base origin plus the path/query/hash
    // that just passed the checks above, rather than passing the raw `fullUrl`
    // (derived directly from the `url` argument) to fetch. This keeps the value
    // reaching fetchImpl tied to the validated `parsedFull` object so CodeQL's
    // taint tracking can see it as guarded (js/client-side-request-forgery, CWE-918).
    const safeUrl = `${baseOrigin}${parsedFull.pathname}${parsedFull.search}${parsedFull.hash}`;
    const headers = new Headers(init.headers);
    if (authToken) headers.set("Authorization", `Bearer ${authToken}`);
    const csrf = getCsrfToken();
    if (csrf) headers.set("X-CSRFToken", csrf);
    const { signal, cleanup, timedOut } = withTimeoutSignal(init.signal ?? undefined, timeoutMs);
    const requestInit = {
      ...init,
      headers,
      credentials: "include",
      signal,
    } satisfies RequestInit;
    let res: Response;
    try {
      res = isSafeRequest(init)
        ? await fetchWithTransientRetry(fetchImpl, safeUrl, requestInit, transientRetryDelaysMs)
        : await fetchImpl(safeUrl, requestInit);
    } catch (e) {
      // A stalled request (no status, no failure — see #7074) never rejects
      // fetch() on its own; our timeout is what aborts it. Surface that as a
      // clear, user-facing message rather than a bare AbortError so callers
      // (useFetch/useFetchWithRetry error states) show something actionable.
      // A caller-initiated abort (e.g. an unmounted component's own signal)
      // is left as-is — those are already swallowed by hooks' `cancelled`
      // checks and aren't a "request stalled" condition.
      if (timedOut.current) {
        // The URL stays out of the message, which pages show to the user.
        const seconds = Math.round(timeoutMs / 1000);
        console.warn(`Request timed out after ${seconds}s: ${safeUrl}`);
        const timeoutErr = new Error(`Request timed out after ${seconds}s`);
        (timeoutErr as any).timeout = true;
        throw timeoutErr;
      }
      throw e;
    } finally {
      cleanup();
    }
    if (!res.ok) {
      if (res.status === 401 && typeof window !== "undefined") {
        window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
      }
      // Prefer the backend's `detail` message (e.g. actionable 401 guidance)
      // over the generic status text, so admin screens can surface it as-is
      // instead of a bare "HTTP 401 - Unauthorized" (#6058).
      let message = TRANSIENT_HTTP_STATUSES.has(res.status)
        ? "The backend service is temporarily unavailable. Please try again."
        : `HTTP ${res.status} - ${res.statusText}`;
      console.warn(`HTTP ${res.status} from ${safeUrl}`);
      let code: string | undefined;
      let body: any;
      try {
        body = await res.json();
        // A stable machine-readable failure code (e.g. POST /chat's
        // "mcp_unreachable") that callers can map to their own wording.
        if (typeof body?.code === "string") code = body.code;
        if (
          !TRANSIENT_HTTP_STATUSES.has(res.status) &&
          typeof body?.detail === "string" &&
          body.detail.trim()
        ) {
          message = body.detail;
        }
      } catch {
        // response body was not JSON; fall back to the generic message above
      }
      const err = new Error(message);
      (err as any).status = res.status;
      (err as any).headers = res.headers;
      (err as any).code = code;
      // The parsed error body, for callers that need more than `detail`
      // (e.g. the current document a 409 from PUT /chat/conversation carries).
      (err as any).body = body;
      throw err;
    }
    return res;
  }

  // `timeoutMs` overrides the client-wide fetchTimeoutMs for one request that
  // is legitimately slow (e.g. a chat turn against a local LLM, see postChat).
  async function fetchJson<T>(
    url: string,
    init: RequestInit = {},
    timeoutMs: number = fetchTimeoutMs,
  ): Promise<T> {
    const res = await sendAuthenticated(url, init, timeoutMs);
    return res.json() as Promise<T>;
  }

  // Same as fetchJson, but also returns the response headers, for endpoints
  // that signal state out of band (e.g. the admin warming header, #10754).
  async function fetchJsonWithHeaders<T>(
    url: string,
    init: RequestInit = {},
    timeoutMs: number = fetchTimeoutMs,
  ): Promise<{ data: T; headers: Headers }> {
    const res = await sendAuthenticated(url, init, timeoutMs);
    return { data: (await res.json()) as T, headers: res.headers };
  }

  // Same authenticated request/error handling as fetchJson, but parses the
  // successful response body as text instead of JSON — needed for endpoints
  // like GET /logs that return PlainTextResponse rather than JSON
  // (umbrella issue #6109; authenticated-logs follow-up #6111).
  async function fetchText(url: string, init: RequestInit = {}): Promise<string> {
    const res = await sendAuthenticated(url, init);
    return res.text();
  }

  // Same again for a binary download (the backup zip, #12101). sendAuthenticated
  // throws on any non-2xx response, so an error body is never returned as a file.
  async function fetchBlob(url: string, init: RequestInit = {}): Promise<Blob> {
    const res = await sendAuthenticated(url, init);
    return res.blob();
  }

  return {
    setAuthToken,
    getStoredAuthToken,
    login,
    logout,
    fetchJson,
    fetchJsonWithHeaders,
    fetchText,
    fetchBlob,
  };
}

// Use a dynamic fetch that resolves to the current global fetch implementation
// so tests can stub/mutate globalThis.fetch after import time.
const dynamicFetch: typeof fetch = ((...args: Parameters<typeof fetch>) =>
  (globalThis.fetch as any)(...args)) as typeof fetch;

const defaultClient = createClient(() => API_BASE, null, dynamicFetch, {
  getCsrfToken: defaultGetCsrfToken,
  storage: typeof localStorage === "undefined" ? undefined : localStorage,
});

export const setAuthToken = defaultClient.setAuthToken;
export const getStoredAuthToken = defaultClient.getStoredAuthToken;
export const login = defaultClient.login;
export const logout = defaultClient.logout;
export const fetchJson = defaultClient.fetchJson;
export const fetchJsonWithHeaders = defaultClient.fetchJsonWithHeaders;
export const fetchText = defaultClient.fetchText;
export const fetchBlob = defaultClient.fetchBlob;

/* ------------------------------------------------------------------ */
/* API wrappers                                                        */
/* ------------------------------------------------------------------ */

// In-flight-only cache, same pattern as `getConfig`'s below (see that
// comment for the full rationale) — shares one request across concurrent
// callers, cleared as soon as it settles so a later call (e.g. after
// PlotDataContext's `refresh()` bumps `reloadToken`) still gets a fresh
// fetch rather than a stale result. Added alongside the new `/groups` fetch
// in #7189 so introducing that extra per-load request didn't raise the
// total `/owners`+`/groups`+`/config` request count for a `/plot` load
// (#7213).
type OwnersParseResult = ReturnType<typeof ownersContractSchema.parse>;
let inFlightOwnersFetch: Promise<OwnersParseResult> | null = null;

// Closed accounts are left out of every current view here, in one place, so no
// list or picker has to remember to (#12161). Only empty accounts can be
// closed, so totals do not change.
const withoutClosedAccountIds = <T extends OwnerSummary>(summary: T): T => {
  const closed = new Set(Object.keys(summary.closed_accounts ?? {}).map((id) => id.toLowerCase()));
  if (closed.size === 0) return summary;
  return { ...summary, accounts: summary.accounts.filter((id) => !closed.has(id.toLowerCase())) };
};

// For a past date an account still counts if it was open then, so closing one
// never rewrites an earlier figure.
const withoutClosedAccounts = <T extends { accounts: Account[] }>(portfolio: T, asOf?: string | null): T => ({
  ...portfolio,
  accounts: portfolio.accounts.filter(
    (account) => !account.closed_date || (asOf != null && asOf !== "" && account.closed_date > asOf),
  ),
});

/** List all owners and their open accounts; `closed_accounts` names the rest. */
export const getOwners = async () => {
  if (!inFlightOwnersFetch) {
    inFlightOwnersFetch = fetchJson<OwnerSummary[]>(`${API_BASE}/owners`)
      .then((raw) => ownersContractSchema.parse(raw).map(withoutClosedAccountIds))
      .finally(() => {
        inFlightOwnersFetch = null;
      });
  }
  return inFlightOwnersFetch;
};

/** Fetch the portfolio tree for a single owner, open accounts only unless `includeClosed`. */
export const getPortfolio = async (
  owner: string,
  opts: { asOf?: string | null; includeClosed?: boolean } = {},
) => {
  const params = new URLSearchParams();
  if (opts.asOf) params.set("as_of", opts.asOf);
  const qs = params.toString();
  const portfolio = portfolioContractSchema.parse(
    await fetchJson<Portfolio>(`${API_BASE}/portfolio/${owner}${qs ? `?${qs}` : ""}`),
  );
  return opts.includeClosed ? portfolio : withoutClosedAccounts(portfolio, opts.asOf);
};

/** Retrieve return contribution aggregated by sector for an owner portfolio. */
export const getOwnerSectorContributions = (
  owner: string,
  opts: { asOf?: string | null } = {},
) => {
  const params = new URLSearchParams();
  if (opts.asOf) params.set("as_of", opts.asOf);
  const qs = params.toString();
  const url = qs
    ? `${API_BASE}/portfolio/${owner}/sectors?${qs}`
    : `${API_BASE}/portfolio/${owner}/sectors`;
  return fetchJson<SectorContribution[]>(url);
};

/** Retrieve exposure aggregated by quote currency for an owner portfolio (#9686). */
export const getOwnerCurrencyContributions = (
  owner: string,
  opts: { asOf?: string | null } = {},
) => {
  const params = new URLSearchParams();
  if (opts.asOf) params.set("as_of", opts.asOf);
  const qs = params.toString();
  const url = qs
    ? `${API_BASE}/portfolio/${owner}/currencies?${qs}`
    : `${API_BASE}/portfolio/${owner}/currencies`;
  return fetchJson<CurrencyContribution[]>(url);
};

// Same in-flight-only sharing as `getOwners` above and `getConfig` below.
type GroupsParseResult = ReturnType<typeof groupsContractSchema.parse>;
let inFlightGroupsFetch: Promise<GroupsParseResult> | null = null;

/** List the configured groups (e.g. "adults", "children"). */
export const getGroups = async () => {
  if (!inFlightGroupsFetch) {
    inFlightGroupsFetch = fetchJson<GroupSummary[]>(`${API_BASE}/groups`)
      .then((raw) => groupsContractSchema.parse(raw))
      .finally(() => {
        inFlightGroupsFetch = null;
      });
  }
  return inFlightGroupsFetch;
};

/** Get the aggregated portfolio for a group of owners. */
export const getGroupPortfolio = async (
  slug: string,
  opts: { asOf?: string | null; includeClosed?: boolean } = {},
) => {
  const params = new URLSearchParams();
  if (opts.asOf) params.set("as_of", opts.asOf);
  const qs = params.toString();
  const group = groupPortfolioContractSchema.parse(
    await fetchJson<GroupPortfolio>(
      `${API_BASE}/portfolio-group/${slug}${qs ? `?${qs}` : ""}`,
    ),
  );
  return opts.includeClosed ? group : withoutClosedAccounts(group, opts.asOf);
};

// Only a backend that cannot refresh in the background (Lambda) answers
// POST /prices/refresh after the run, which can far exceed the default timeout.
const REFRESH_PRICES_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Start a price refresh of held and watched tickers. `status` is "running"
 * (poll `getRefreshPricesProgress(run_id)`) or "ok" when already complete.
 */
export const refreshPrices = () =>
  fetchJson<{
    status: string;
    timestamp?: string | null;
    run_id?: string;
    /** True when a refresh was already running and this request joined it. */
    joined?: boolean;
  }>(
    `${API_BASE}/prices/refresh?wait=false`,
    { method: "POST" },
    REFRESH_PRICES_TIMEOUT_MS
  );

/** Poll-friendly status for an in-flight price refresh (see /prices/refresh). */
export const getRefreshPricesProgress = (runId?: string) =>
  fetchJson<{
    running: boolean;
    total: number;
    completed: number;
    current_ticker: string | null;
    run?: {
      state: "running" | "ok" | "failed" | "unknown";
      timestamp: string | null;
    };
  }>(
    `${API_BASE}/prices/refresh/progress${
      runId ? `?run_id=${encodeURIComponent(runId)}` : ""
    }`
  );

/**
 * An intraday quote scaled exactly like the stored closes (see
 * backend/common/live_prices.py): `price` is in the units of the instrument's
 * historical `close`, `price_gbp` in the units of its `close_gbp` / holding
 * price.
 */
export type LiveQuote = {
  price: number;
  price_gbp: number;
  currency: string;
  previous_close: number | null;
  change_pct: number | null;
  timestamp: string;
  market_state: string | null;
  is_stale: boolean;
};

/** Live quotes keyed by upper-cased ticker; tickers without one are absent. */
export const getLiveQuotes = (tickers: string[], signal?: AbortSignal) => {
  const params = new URLSearchParams({ tickers: tickers.join(",") });
  return fetchJson<{ quotes: Record<string, LiveQuote> }>(
    `${API_BASE}/prices/live/quotes?${params.toString()}`,
    { signal },
  );
};

/**
 * Fetch quote snapshots for a list of symbols.
 *
 * GET /api/quotes returns 502 when every requested symbol fails
 * (backend/routes/quotes.py, #8096); a partial failure is still a 200 list.
 * That 502 means "no quotes right now": fetchJson retries it twice with
 * bounded delays, then rejects with the generic "temporarily unavailable"
 * message and `status: 502`, which the Watchlist and SeedCatalogue show as a
 * recoverable error (the next poll or retry can succeed) (#8098).
 */
export const getQuotes = (symbols: string[], signal?: AbortSignal) => {
  const params = new URLSearchParams({ symbols: symbols.join(",") });
  return fetchJson<{
    name?: string | null;
    symbol: string;
    price: number | null;
    open?: number | null;
    high?: number | null;
    low?: number | null;
    previous_close?: number | null;
    volume?: number | null;
    timestamp?: number | null;
    timezone?: string | null;
    market_state?: string | null;
    currency?: string | null;
    quote_type?: string | null;
  }[]>(`${API_BASE}/api/quotes?${params.toString()}`, { signal })
    .then((rows) =>
      rows.map((r) => {
        const change =
          r.price != null && r.previous_close != null
            ? r.price - r.previous_close
            : null;
        const changePct =
          change != null && r.previous_close
            ? (change / r.previous_close) * 100
            : null;
        return {
          name: r.name ?? null,
          symbol: r.symbol,
          last: r.price ?? null,
          open: r.open ?? null,
          high: r.high ?? null,
          low: r.low ?? null,
          change,
          changePct,
          volume: r.volume ?? null,
          marketTime: r.timestamp
            ? new Date(r.timestamp * 1000).toISOString()
            : null,
          marketState: r.market_state ?? "UNKNOWN",
          currency: r.currency ?? null,
          quoteType: r.quote_type ?? null,
        } as QuoteRow;
      }),
    );
};

/** Retrieve recent news headlines for a ticker. */
export const getNews = (ticker: string, signal?: AbortSignal) => {
  const params = new URLSearchParams({ ticker });
  return fetchJson<NewsItem[]>(`${API_BASE}/news?${params.toString()}`, {
    signal,
  }).then((items) =>
    items.map((item) => ({
      headline: item.headline,
      url: item.url,
      source: cleanOptionalString(item.source ?? null),
      published_at: cleanOptionalString(item.published_at ?? null),
      stale: item.stale ?? false,
    })),
  );
};

/**
 * Aggregate market overview data. Pass `includeSectors: false` when the
 * caller loads sectors itself via `getMarketSectors`, so the backend skips
 * that fetch.
 */
export const getMarketOverview = (options: { includeSectors?: boolean } = {}) => {
  const query = options.includeSectors === false ? "?sectors=false" : "";
  return fetchJson<MarketOverview>(`${API_BASE}/market/overview${query}`);
};

/** Index levels and % change over `period` (1D uses the live quote). */
export const getMarketIndexes = (period: MarketPeriod, signal?: AbortSignal) =>
  fetchJson<MarketIndexes>(
    `${API_BASE}/market/indexes?${new URLSearchParams({ period }).toString()}`,
    { signal },
  );

/** Benchmark index levels with day/1W/1M/1Y points and % changes. */
export const getIndexSummary = (signal?: AbortSignal) =>
  fetchJson<IndexSummary>(`${API_BASE}/market/index-summary`, { signal });

/**
 * Sector % change for a region over `period`; omit `region` for the
 * configured default and `period` for day-on-day.
 */
export const getMarketSectors = (
  region?: SectorRegion,
  signal?: AbortSignal,
  period?: MarketPeriod,
) => {
  const params = new URLSearchParams();
  if (region) params.set("region", region);
  if (period) params.set("period", period);
  const search = params.toString();
  const query = search ? `?${search}` : "";
  return fetchJson<RegionSectors>(`${API_BASE}/market/sectors${query}`, { signal });
};

/** Returns, recent history and representative constituents for one sector. */
export const getSectorDetail = (
  region: SectorRegion,
  sector: string,
  signal?: AbortSignal,
) =>
  fetchJson<SectorDetail>(
    `${API_BASE}/market/sectors/${encodeURIComponent(region)}/${encodeURIComponent(sector)}`,
    { signal },
  );

/** Retrieve top movers across tickers for a period. */
export const getTopMovers = (
  tickers: string[],
  days: number,
  limit = 10,
) => {
  const params = new URLSearchParams({
    tickers: tickers.join(","),
    days: String(days),
  });
  if (limit) params.set("limit", String(limit));
  return fetchJson<{ gainers: MoverRow[]; losers: MoverRow[] }>(
    `${API_BASE}/movers?${params.toString()}`,
  );
};

export type OpportunitiesResponse = {
  entries: OpportunityEntry[];
  signals: TradingSignal[];
  context: {
    source: "group" | "watchlist";
    group?: string | null;
    tickers?: string[];
    days: number;
    anomalies?: string[];
  };
};

export const getOpportunities = ({
  group,
  tickers,
  days = 1,
  limit = 10,
  minWeight = 0,
}: {
  group?: string;
  tickers?: string[];
  days?: number;
  limit?: number;
  minWeight?: number;
}) => {
  const params = new URLSearchParams({ days: String(days) });
  if (limit) params.set("limit", String(limit));
  if (minWeight) params.set("min_weight", String(minWeight));

  if (group && tickers?.length) {
    throw new Error("Specify either group or tickers, not both");
  }
  if (group) {
    params.set("group", group);
  } else if (tickers?.length) {
    params.set("tickers", tickers.join(","));
  } else {
    throw new Error("Either group or tickers must be provided");
  }

  return fetchJson<OpportunitiesResponse>(
    `${API_BASE}/opportunities?${params.toString()}`,
  );
};

/** Retrieve top movers for a group portfolio. */
export const getGroupMovers = (
  slug: string,
  days: number,
  limit = 10,
  minWeight = 0,
) => {
  const params = new URLSearchParams({ days: String(days) });
  if (limit) params.set("limit", String(limit));
  if (minWeight) params.set("min_weight", String(minWeight));
  return fetchJson<{ gainers: MoverRow[]; losers: MoverRow[] }>(
    `${API_BASE}/portfolio-group/${slug}/movers?${params.toString()}`,
  );
};

/** Retrieve available predefined events for scenario testing. */
export const getEvents = () => fetchJson<ScenarioEvent[]>(`${API_BASE}/events`);

/** Apply a predefined scenario to all portfolios. */
/** GBP per one unit of a currency, from the FX cache (#9768). */
export interface GbpRate {
  currency: string;
  /** null when no rate is stored (never an invented one). */
  gbp_per_unit: number | null;
  source: string | null;
}

/** GBP per one unit of `currency`, as the portfolio's holdings are valued. */
export const getGbpRate = (currency: string) =>
  fetchJson<GbpRate>(
    `${API_BASE}/fx/gbp-rate?${new URLSearchParams({ currency }).toString()}`,
  );

/**
 * Revalue every portfolio for `currency` moving `pct` percent against GBP.
 * `pct` is the change in the GBP value of one unit of `currency`:
 * `{ currency: "USD", pct: -10 }` means USD weakens 10% against GBP.
 */
export const runFxScenario = ({
  currency,
  pct,
}: {
  currency: string;
  pct: number;
}) => {
  const params = new URLSearchParams({ currency, pct: String(pct) });
  return fetchJson<FxScenarioResult[]>(
    `${API_BASE}/scenario/fx?${params.toString()}`,
  );
};

export const runScenario = ({
  event_id,
  horizons,
}: {
  event_id: string;
  horizons: string[];
}) => {
  const params = new URLSearchParams({
    event_id,
    horizons: horizons.join(","),
  });
  return fetchJson<ScenarioResult[]>(
    `${API_BASE}/scenario/historical?${params.toString()}`,
  );
};

export type GroupInstrumentFilters = {
  owner?: string;
  account_type?: string;
};

type GroupDataOptions = { asOf?: string | null };

const cacheKeyForGroupInstruments = (
  slug: string,
  { owner, account_type: accountType }: GroupInstrumentFilters,
  opts: GroupDataOptions = {},
) => `${slug}::${owner ?? ""}::${accountType ?? ""}::${opts.asOf ?? ""}`;

type GroupInstrumentCacheEntry = {
  promise: Promise<InstrumentSummary[]>;
  value?: InstrumentSummary[];
};

const groupInstrumentCache = new Map<string, GroupInstrumentCacheEntry>();

/** Retrieve per-ticker aggregation for a group portfolio. */
export const getGroupInstruments = (
  slug: string,
  filters: GroupInstrumentFilters = {},
  opts: GroupDataOptions = {},
) => {
  const params = new URLSearchParams();
  if (filters.owner) params.set("owner", filters.owner);
  const accountType = filters.account_type;
  if (accountType) params.set("account_type", accountType);
  if (opts.asOf) params.set("as_of", opts.asOf);
  const query = params.toString();
  const url = query
    ? `${API_BASE}/portfolio-group/${slug}/instruments?${query}`
    : `${API_BASE}/portfolio-group/${slug}/instruments`;
  return fetchJson<InstrumentSummary[]>(url);
};

export const getCachedGroupInstruments = (
  slug: string,
  filters: GroupInstrumentFilters = {},
  opts: GroupDataOptions = {},
) => {
  const key = cacheKeyForGroupInstruments(slug, filters, opts);
  const existing = groupInstrumentCache.get(key);
  if (existing?.value) {
    return Promise.resolve(existing.value);
  }

  if (existing) {
    return existing.promise.then((rows) => {
      existing.value = rows;
      return rows;
    });
  }

  const promise = getGroupInstruments(slug, filters, opts)
    .then((rows) => {
      const entry = groupInstrumentCache.get(key);
      if (entry) entry.value = rows;
      return rows;
    })
    .catch((err) => {
      // A failed request must not poison the cache: leaving the rejected
      // promise cached would make every subsequent caller (e.g. a user
      // clicking "Retry") replay the same failure forever with no new
      // network request, recoverable only by a full page reload. Evict the
      // entry so the next call issues a fresh request instead.
      const entry = groupInstrumentCache.get(key);
      if (entry && entry.promise === promise) {
        groupInstrumentCache.delete(key);
      }
      throw err;
    });

  groupInstrumentCache.set(key, { promise });
  return promise;
};

export const clearGroupInstrumentCache = (slug?: string) => {
  if (!slug) {
    groupInstrumentCache.clear();
    return;
  }
  const prefix = `${slug}::`;
  for (const key of groupInstrumentCache.keys()) {
    if (key.startsWith(prefix)) {
      groupInstrumentCache.delete(key);
    }
  }
};

/** Retrieve return contribution aggregated by sector for a group portfolio. */
export const getGroupSectorContributions = (
  slug: string,
  opts: { asOf?: string | null } = {},
) => {
  const params = new URLSearchParams();
  if (opts.asOf) params.set("as_of", opts.asOf);
  const qs = params.toString();
  const url = qs
    ? `${API_BASE}/portfolio-group/${slug}/sectors?${qs}`
    : `${API_BASE}/portfolio-group/${slug}/sectors`;
  return fetchJson<SectorContribution[]>(url);
};

/** Retrieve return contribution aggregated by region for a group portfolio. */
export const getGroupRegionContributions = (
  slug: string,
  opts: { asOf?: string | null } = {},
) => {
  const params = new URLSearchParams();
  if (opts.asOf) params.set("as_of", opts.asOf);
  const qs = params.toString();
  const url = qs
    ? `${API_BASE}/portfolio-group/${slug}/regions?${qs}`
    : `${API_BASE}/portfolio-group/${slug}/regions`;
  return fetchJson<RegionContribution[]>(url);
};

/** Retrieve exposure aggregated by quote currency for a group portfolio (#9686). */
export const getGroupCurrencyContributions = (
  slug: string,
  opts: { asOf?: string | null } = {},
) => {
  const params = new URLSearchParams();
  if (opts.asOf) params.set("as_of", opts.asOf);
  const qs = params.toString();
  const url = qs
    ? `${API_BASE}/portfolio-group/${slug}/currencies?${qs}`
    : `${API_BASE}/portfolio-group/${slug}/currencies`;
  return fetchJson<CurrencyContribution[]>(url);
};

/** Real exposure by country, sector and holding, looking through funds (#9974). */
export const getGroupLookThrough = (
  slug: string,
  opts: { asOf?: string | null; holdingsLimit?: number } = {},
) => {
  const params = new URLSearchParams();
  if (opts.asOf) params.set("as_of", opts.asOf);
  if (opts.holdingsLimit != null) params.set("holdings_limit", String(opts.holdingsLimit));
  const qs = params.toString();
  const url = qs
    ? `${API_BASE}/portfolio-group/${slug}/look-through?${qs}`
    : `${API_BASE}/portfolio-group/${slug}/look-through`;
  return fetchJson<LookThroughExposure>(url);
};

/** Real exposure by country, sector and holding for an owner portfolio (#9974). */
export const getOwnerLookThrough = (
  owner: string,
  opts: { asOf?: string | null; holdingsLimit?: number } = {},
) => {
  const params = new URLSearchParams();
  if (opts.asOf) params.set("as_of", opts.asOf);
  if (opts.holdingsLimit != null) params.set("holdings_limit", String(opts.holdingsLimit));
  const qs = params.toString();
  const url = qs
    ? `${API_BASE}/portfolio/${owner}/look-through?${qs}`
    : `${API_BASE}/portfolio/${owner}/look-through`;
  return fetchJson<LookThroughExposure>(url);
};

/** Fund charges plus 12 months of fees paid, per account and in total (#10482). */
export const getOwnerAllInCost = (owner: string) =>
  fetchJson<AllInCost>(`${API_BASE}/fund-upkeep/${encodeURIComponent(owner)}/all-in-cost`);

export const getGroupAllInCost = (slug: string) =>
  fetchJson<AllInCost>(`${API_BASE}/fund-upkeep/group/${encodeURIComponent(slug)}/all-in-cost`);

/** Per-trade costs from the ledger and a cross-platform tariff replay (#11670). */
export const getTradingCosts = (owner: string) =>
  fetchJson<TradingCostReport>(`${API_BASE}/trading-costs/${encodeURIComponent(owner)}`);

/** Fund data proposals from the upkeep bot (#10482); nothing is saved until approved. */
export const getFundUpkeepProposals = (status?: FundUpkeepProposal["status"]) =>
  fetchJson<FundUpkeepProposal[]>(
    status
      ? `${API_BASE}/fund-upkeep/proposals?${new URLSearchParams({ status }).toString()}`
      : `${API_BASE}/fund-upkeep/proposals`,
  );

/** Approve (write with an audit entry), reject, or undo an approved proposal (#10482). */
export const decideFundUpkeepProposal = (id: string, action: "approve" | "reject" | "undo") =>
  fetchJson<FundUpkeepProposal>(
    `${API_BASE}/fund-upkeep/proposals/${encodeURIComponent(id)}/${action}`,
    { method: "POST" },
  );

/** One instrument's country/sector/top-holding breakdown (#9974). */
export const getInstrumentAllocation = (ticker: string, signal?: AbortSignal) =>
  fetchJson<InstrumentAllocation>(
    `${API_BASE}/instrument/allocation?${new URLSearchParams({ ticker }).toString()}`,
    { signal },
  );

/** Owners' exposure to one instrument through funds' published top holdings (#11476). */
export const getInstrumentIndirectExposure = (ticker: string, signal?: AbortSignal) =>
  fetchJson<InstrumentIndirectExposure>(
    `${API_BASE}/instrument/indirect-exposure?${new URLSearchParams({ ticker }).toString()}`,
    { signal },
  );

/** Look-through fetches can take several seconds (two sources, throttled). */
const LOOK_THROUGH_REFRESH_TIMEOUT_MS = 60_000;

/**
 * Fetch one fund's look-through data from Morningstar/justETF now and store
 * it (#9974). ``ticker`` is the full ``SYMBOL.EXCHANGE`` ticker, e.g.
 * ``MINV.L``; dots inside a symbol are written as hyphens (``BT-A.L``), so
 * the exchange is everything after the last dot. A ticker without an
 * exchange is rejected rather than guessed.
 */
export const refreshInstrumentLookThrough = (ticker: string) => {
  const lastDot = ticker.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === ticker.length - 1) {
    return Promise.reject(new Error(`Ticker ${ticker} has no exchange suffix`));
  }
  const symbol = ticker.slice(0, lastDot);
  const exchange = ticker.slice(lastDot + 1);
  return fetchJson<InstrumentAllocationRefresh>(
    `${API_BASE}/instrument/admin/${encodeURIComponent(exchange)}/${encodeURIComponent(symbol)}/look-through`,
    { method: "POST" },
    LOOK_THROUGH_REFRESH_TIMEOUT_MS,
  );
};

/** An owner's total return (price plus income, net of deposits) over ``days`` (#10763). */
export const getOwnerTotalReturn = (
  owner: string,
  days = 365,
  opts: { asOf?: string | null } = {},
) => {
  const params = new URLSearchParams({ days: String(days) });
  if (opts.asOf) params.set("as_of", opts.asOf);
  return fetchJson<OwnerTotalReturn>(
    `${API_BASE}/performance/${encodeURIComponent(owner)}/total-return?${params.toString()}`,
  );
};

/** {@link getOwnerTotalReturn} for each of the owner's accounts (#11663). */
export const getAccountTotalReturns = (
  owner: string,
  days = 365,
  opts: { asOf?: string | null } = {},
) => {
  const params = new URLSearchParams({ days: String(days) });
  if (opts.asOf) params.set("as_of", opts.asOf);
  return fetchJson<AccountTotalReturns>(
    `${API_BASE}/performance/${encodeURIComponent(owner)}/total-return/accounts?${params.toString()}`,
  );
};

/** Fetch performance metrics for an owner */
export const getPerformance = (
  owner: string,
  days = 365,
  excludeCash = false,
  opts: { asOf?: string | null } = {},
): Promise<PerformanceResponse> => {
  const params = new URLSearchParams({ days: String(days) });
  if (excludeCash) params.set("exclude_cash", "1");
  if (opts.asOf) params.set("as_of", opts.asOf);
  const base = fetchJson<{
    owner: string;
    history: PerformancePoint[];
    reporting_date?: string | null;
    previous_date?: string | null;
    data_quality_issues?: {
      date: string;
      value: number;
      previous_value: number;
      next_value: number;
    }[];
    unconverted_holdings?: UnconvertedHolding[];
    cumulative_return_basis?: string | null;
    cumulative_return_unavailable_reason?: string | null;
  }>(
    `${API_BASE}/performance/${owner}?${params.toString()}`,
  );
  const twr = fetchJson<{ owner: string; time_weighted_return: number | null }>(
    `${API_BASE}/performance/${owner}/twr?days=${days}${
      opts.asOf ? `&as_of=${encodeURIComponent(opts.asOf)}` : ""
    }`,
  );
  const xirr = fetchJson<{
    owner: string;
    xirr: number | null;
    xirr_unavailable_reason?: string | null;
  }>(
    `${API_BASE}/performance/${owner}/xirr?days=${days}${
      opts.asOf ? `&as_of=${encodeURIComponent(opts.asOf)}` : ""
    }`,
  );
  return Promise.all([base, twr, xirr]).then(([p, t, x]) => ({
    history: p.history,
    time_weighted_return: t.time_weighted_return,
    xirr: x.xirr,
    xirrUnavailableReason: x.xirr_unavailable_reason ?? null,
    reportingDate: p.reporting_date ?? null,
    previousDate: p.previous_date ?? null,
    dataQualityIssues:
      p.data_quality_issues?.map((issue) => ({
        date: issue.date,
        value: issue.value,
        previousValue: issue.previous_value,
        nextValue: issue.next_value,
      })) ?? [],
    cumulativeReturnBasis: p.cumulative_return_basis ?? null,
    cumulativeReturnUnavailableReason: p.cumulative_return_unavailable_reason ?? null,
  }));
};

export const getAlphaVsBenchmark = (
  owner: string,
  benchmark: string,
  days = 365,
  opts: { asOf?: string | null } = {},
) => {
  const params = new URLSearchParams({ benchmark, days: String(days) });
  if (opts.asOf) params.set("as_of", opts.asOf);
  return fetchJson<AlphaResponse>(
    `${API_BASE}/performance/${owner}/alpha?${params.toString()}`,
  );
};

export const getPortfolioHoldings = (owner: string, date: string) =>
  fetchJson<{ owner: string; date: string; holdings: HoldingValue[] }>(
    `${API_BASE}/performance/${owner}/holdings?date=${encodeURIComponent(date)}`,
  );

export const getTrackingError = (
  owner: string,
  benchmark: string,
  days = 365,
  opts: { asOf?: string | null } = {},
) => {
  const params = new URLSearchParams({ benchmark, days: String(days) });
  if (opts.asOf) params.set("as_of", opts.asOf);
  return fetchJson<TrackingErrorResponse>(
    `${API_BASE}/performance/${owner}/tracking-error?${params.toString()}`,
  );
};

export const getMaxDrawdown = (
  owner: string,
  days = 365,
  opts: { asOf?: string | null } = {},
) => {
  const params = new URLSearchParams({ days: String(days) });
  if (opts.asOf) params.set("as_of", opts.asOf);
  return fetchJson<MaxDrawdownResponse>(
    `${API_BASE}/performance/${owner}/max-drawdown?${params.toString()}`,
  );
};

/**
 * Local / FX / income / other split of the owner's ledger P&L over the same
 * window as the time-weighted return (#9804). Owner scope only.
 */
export const getFxAttribution = (
  owner: string,
  days = 365,
  opts: { asOf?: string | null } = {},
) => {
  const params = new URLSearchParams({ days: String(days) });
  if (opts.asOf) params.set("as_of", opts.asOf);
  return fetchJson<FxAttributionResponse>(
    `${API_BASE}/performance/${encodeURIComponent(owner)}/fx-attribution?${params.toString()}`,
  );
};

export const getReturnComparison = (owner: string, days = 365) =>
  fetchJson<ReturnComparisonResponse>(
    `${API_BASE}/returns/compare?owner=${encodeURIComponent(owner)}&days=${days}`,
  );

// The group performance endpoints are expensive (each recomputes the combined
// household series), and the dashboard effect can fire twice for the same
// inputs (React StrictMode double-invoke, a quick remount). Without sharing,
// both copies hit the backend concurrently, roughly doubling server time
// until one of them exceeds DEFAULT_FETCH_TIMEOUT_MS and is aborted -- and
// that aborted copy was the one driving the page (#7629). Identical GETs
// already in flight now share one request; the entry is dropped once it
// settles so a later reload still fetches fresh data (same pattern as
// getOwners/getGroups above).
const inFlightGroupPerformanceFetches = new Map<string, Promise<unknown>>();

const fetchGroupPerformanceJson = <T>(url: string): Promise<T> => {
  let pending = inFlightGroupPerformanceFetches.get(url) as Promise<T> | undefined;
  if (!pending) {
    pending = fetchJson<T>(url).finally(() => {
      inFlightGroupPerformanceFetches.delete(url);
    });
    inFlightGroupPerformanceFetches.set(url, pending);
  }
  return pending;
};

/**
 * Forget in-flight group performance requests so the next call fetches anew.
 * Each entry clears itself on settle, so the app has no need for this. Tests
 * do: a stub that never settles, or one that falls through to the real
 * network, would otherwise hand its pending promise to the next test.
 */
export const clearGroupPerformanceInFlight = () => {
  inFlightGroupPerformanceFetches.clear();
};

/** ``&as_of=...`` for a group metric URL, or nothing without a pricing date (#7214). */
const asOfParam = (opts: { asOf?: string | null }) =>
  opts.asOf ? `&as_of=${encodeURIComponent(opts.asOf)}` : "";

/**
 * Group-scope alpha vs benchmark.
 *
 * Valid for group scope: the backend computes this from the *combined* group
 * portfolio series, not by averaging each member's alpha. Call chain:
 * `backend/routes/performance.py:group_alpha` ->
 * `backend/common/portfolio_utils.py:compute_group_alpha_vs_benchmark` ->
 * `_alpha_vs_benchmark(group=True)` -> `_portfolio_value_series(group=True)`,
 * which values the holdings of `group_portfolio.build_group_portfolio` (every
 * member's accounts merged) and sums them into one daily series. A group's
 * alpha is therefore a real aggregate figure, not the mean of its members'
 * alphas. Pinned by `tests/common/test_group_alpha_combined_series.py`.
 *
 * Owner-scoped alpha is unchanged and still comes from
 * {@link getAlphaVsBenchmark} (`/performance/{owner}/alpha`).
 */
export const getGroupAlphaVsBenchmark = (
  slug: string,
  benchmark: string,
  days = 365,
  opts: { asOf?: string | null } = {},
) =>
  fetchGroupPerformanceJson<AlphaResponse>(
    `${API_BASE}/performance-group/${slug}/alpha?benchmark=${benchmark}&days=${days}${asOfParam(opts)}`,
  );

/**
 * Group-scope tracking error.
 *
 * Valid for group scope, for the same reason as
 * {@link getGroupAlphaVsBenchmark}: `backend/routes/performance.py:group_tracking_error`
 * -> `backend/common/portfolio_utils.py:compute_group_tracking_error` ->
 * `_tracking_error(group=True)` derives it from the combined group
 * portfolio's daily returns (`_portfolio_value_series(group=True)`) against
 * the benchmark, not by averaging per-owner tracking errors. Pinned by
 * `tests/common/test_group_alpha_combined_series.py`. Owner-scoped tracking
 * error is unchanged and still comes from {@link getTrackingError}.
 */
export const getGroupTrackingError = (
  slug: string,
  benchmark: string,
  days = 365,
  opts: { asOf?: string | null } = {},
) =>
  fetchGroupPerformanceJson<TrackingErrorResponse>(
    `${API_BASE}/performance-group/${slug}/tracking-error?benchmark=${benchmark}&days=${days}${asOfParam(opts)}`,
  );

export const getGroupMaxDrawdown = (
  slug: string,
  days = 365,
  opts: { asOf?: string | null } = {},
) =>
  fetchGroupPerformanceJson<MaxDrawdownResponse>(
    `${API_BASE}/performance-group/${slug}/max-drawdown?days=${days}${asOfParam(opts)}`,
  );

/**
 * A group's time-weighted return (a fraction) over ``days``, on its own --
 * without the history and XIRR that {@link getGroupPerformance} also fetches.
 * ``partial`` means a member's ledger was missing, so the figure is incomplete.
 */
export const getGroupTwr = (
  slug: string,
  days = 365,
  opts: { asOf?: string | null } = {},
) =>
  fetchGroupPerformanceJson<
    PeriodGainFields & {
      group: string;
      time_weighted_return: number | null;
      partial?: boolean;
      missing_members?: string[];
    }
  >(
    `${API_BASE}/performance-group/${slug}/twr?days=${days}${
      opts.asOf ? `&as_of=${encodeURIComponent(opts.asOf)}` : ""
    }`,
  );

/** Fetch combined performance metrics for a group (mirrors getPerformance). */
export const getGroupPerformance = (
  slug: string,
  days = 365,
  excludeCash = false,
  opts: { asOf?: string | null } = {},
): Promise<PerformanceResponse> => {
  const params = new URLSearchParams({ days: String(days) });
  if (excludeCash) params.set("exclude_cash", "1");
  if (opts.asOf) params.set("as_of", opts.asOf);
  const base = fetchGroupPerformanceJson<{
    group: string;
    history: PerformancePoint[];
    reporting_date?: string | null;
    previous_date?: string | null;
    data_quality_issues?: {
      date: string;
      value: number;
      previous_value: number;
      next_value: number;
    }[];
    unconverted_holdings?: UnconvertedHolding[];
    cumulative_return_basis?: string | null;
    cumulative_return_unavailable_reason?: string | null;
  }>(
    `${API_BASE}/performance-group/${slug}?${params.toString()}`,
  );
  const twr = getGroupTwr(slug, days, opts);
  const xirr = fetchGroupPerformanceJson<{
    group: string;
    xirr: number | null;
    xirr_unavailable_reason?: string | null;
    partial?: boolean;
    missing_members?: string[];
  }>(
    `${API_BASE}/performance-group/${slug}/xirr?days=${days}${
      opts.asOf ? `&as_of=${encodeURIComponent(opts.asOf)}` : ""
    }`,
  );
  // #7228 (DeepSeek review round 2): a Promise.all here meant a single
  // failing metric endpoint (e.g. twr or xirr timing out) would reject the
  // whole call and blank the group performance dashboard, even though the
  // base history request succeeded. Settle the three requests independently
  // -- the base history is still required (without it there is nothing to
  // chart, so its rejection propagates), but a failed twr/xirr degrades to
  // `null` (rendered as "unavailable" by the caller) instead of taking the
  // whole response down with it.
  return Promise.allSettled([base, twr, xirr]).then(([pResult, tResult, xResult]) => {
    if (pResult.status === "rejected") {
      throw pResult.reason;
    }
    const p = pResult.value;
    const t = tResult.status === "fulfilled" ? tResult.value : null;
    const x = xResult.status === "fulfilled" ? xResult.value : null;

    // #7228: a missing member ledger means TWR/XIRR were computed from an
    // incomplete cash-flow picture -- surface that rather than presenting
    // either figure as an exact number (MUST FIX 1, review round 2).
    const missingMembers = Array.from(
      new Set([...(t?.missing_members ?? []), ...(x?.missing_members ?? [])]),
    );
    return {
      history: p.history,
      time_weighted_return: t?.time_weighted_return ?? null,
      xirr: x?.xirr ?? null,
      // A failed XIRR request is not a calculation XIRR can't do (#7214).
      xirrUnavailableReason: x ? x.xirr_unavailable_reason ?? null : "load_failed",
      reportingDate: p.reporting_date ?? null,
      previousDate: p.previous_date ?? null,
      dataQualityIssues:
        p.data_quality_issues?.map((issue) => ({
          date: issue.date,
          value: issue.value,
          previousValue: issue.previous_value,
          nextValue: issue.next_value,
        })) ?? [],
      partial: Boolean(t?.partial || x?.partial),
      missingMembers,
      cumulativeReturnBasis: p.cumulative_return_basis ?? null,
      cumulativeReturnUnavailableReason: p.cumulative_return_unavailable_reason ?? null,
    };
  });
};

/** Run a simple fundamentals screen across a list of tickers. */
/**
 * A screen's first run for a given watchlist + filters fetches fundamentals
 * for every ticker (350 for the FTSE 350), which can take minutes; repeat runs
 * hit the backend's cache. The default 30s timeout aborted those first runs.
 */
const SCREENER_TIMEOUT_MS = 180_000;

export const getScreener = (
  tickers: string[],
  criteria: {
    peg_max?: number;
    pe_max?: number;
    de_max?: number;
    lt_de_max?: number;
    interest_coverage_min?: number;
    current_ratio_min?: number;
    quick_ratio_min?: number;
    fcf_min?: number;
    eps_min?: number;
    gross_margin_min?: number;
    operating_margin_min?: number;
    net_margin_min?: number;
    ebitda_margin_min?: number;
    roa_min?: number;
    roe_min?: number;
    roi_min?: number;
    dividend_yield_min?: number;
    dividend_payout_ratio_max?: number;
    beta_max?: number;
    shares_outstanding_min?: number;
    float_shares_min?: number;
    market_cap_min?: number;
    high_52w_max?: number;
    low_52w_max?: number;
    low_52w_min?: number;
    avg_volume_min?: number;
    pb_max?: number;
    ps_max?: number;
    ev_ebitda_max?: number;
    revenue_growth_min?: number;
    earnings_growth_min?: number;
    altman_z_min?: number;
    net_debt_to_ebitda_max?: number;
  } = {},
  signal?: AbortSignal,
) => {
  const params = new URLSearchParams({ tickers: tickers.join(",") });
  if (criteria.peg_max != null) params.set("peg_max", String(criteria.peg_max));
  if (criteria.pe_max != null) params.set("pe_max", String(criteria.pe_max));
  if (criteria.de_max != null) params.set("de_max", String(criteria.de_max));
  if (criteria.lt_de_max != null) params.set("lt_de_max", String(criteria.lt_de_max));
  if (criteria.interest_coverage_min != null)
    params.set("interest_coverage_min", String(criteria.interest_coverage_min));
  if (criteria.current_ratio_min != null)
    params.set("current_ratio_min", String(criteria.current_ratio_min));
  if (criteria.quick_ratio_min != null)
    params.set("quick_ratio_min", String(criteria.quick_ratio_min));
  if (criteria.fcf_min != null) params.set("fcf_min", String(criteria.fcf_min));
  if (criteria.eps_min != null) params.set("eps_min", String(criteria.eps_min));
  if (criteria.gross_margin_min != null)
    params.set("gross_margin_min", String(criteria.gross_margin_min));
  if (criteria.operating_margin_min != null)
    params.set("operating_margin_min", String(criteria.operating_margin_min));
  if (criteria.net_margin_min != null)
    params.set("net_margin_min", String(criteria.net_margin_min));
  if (criteria.ebitda_margin_min != null)
    params.set("ebitda_margin_min", String(criteria.ebitda_margin_min));
  if (criteria.roa_min != null) params.set("roa_min", String(criteria.roa_min));
  if (criteria.roe_min != null) params.set("roe_min", String(criteria.roe_min));
  if (criteria.roi_min != null) params.set("roi_min", String(criteria.roi_min));
  if (criteria.dividend_yield_min != null)
    params.set("dividend_yield_min", String(criteria.dividend_yield_min));
  if (criteria.dividend_payout_ratio_max != null)
    params.set(
      "dividend_payout_ratio_max",
      String(criteria.dividend_payout_ratio_max),
    );
  if (criteria.beta_max != null) params.set("beta_max", String(criteria.beta_max));
  if (criteria.shares_outstanding_min != null)
    params.set(
      "shares_outstanding_min",
      String(criteria.shares_outstanding_min),
    );
  if (criteria.float_shares_min != null)
    params.set("float_shares_min", String(criteria.float_shares_min));
  if (criteria.market_cap_min != null)
    params.set("market_cap_min", String(criteria.market_cap_min));
  if (criteria.high_52w_max != null)
    params.set("high_52w_max", String(criteria.high_52w_max));
  if (criteria.low_52w_max != null)
    params.set("low_52w_max", String(criteria.low_52w_max));
  if (criteria.low_52w_min != null)
    params.set("low_52w_min", String(criteria.low_52w_min));
  if (criteria.avg_volume_min != null)
    params.set("avg_volume_min", String(criteria.avg_volume_min));
  if (criteria.pb_max != null) params.set("pb_max", String(criteria.pb_max));
  if (criteria.ps_max != null) params.set("ps_max", String(criteria.ps_max));
  if (criteria.ev_ebitda_max != null)
    params.set("ev_ebitda_max", String(criteria.ev_ebitda_max));
  if (criteria.revenue_growth_min != null)
    params.set("revenue_growth_min", String(criteria.revenue_growth_min));
  if (criteria.earnings_growth_min != null)
    params.set("earnings_growth_min", String(criteria.earnings_growth_min));
  if (criteria.altman_z_min != null)
    params.set("altman_z_min", String(criteria.altman_z_min));
  if (criteria.net_debt_to_ebitda_max != null)
    params.set("net_debt_to_ebitda_max", String(criteria.net_debt_to_ebitda_max));
  return fetchJson<ScreenerResult[]>(
    `${API_BASE}/screener?${params.toString()}`,
    { signal },
    SCREENER_TIMEOUT_MS,
  );
};

/** Valuation profile (NAV, premium/discount, income, gearing, benchmark, risk) for one ticker. */
export const getInstrumentValuation = (ticker: string, signal?: AbortSignal) =>
  fetchJson<InstrumentValuation>(
    `${API_BASE}/screener/valuation?${new URLSearchParams({ ticker }).toString()}`,
    { signal },
  );

/** Technical indicators (trend, RSI, MACD, Bollinger, 52-week range, relative strength) for one ticker. */
export const getInstrumentTechnicals = (ticker: string, signal?: AbortSignal) =>
  fetchJson<InstrumentTechnicals>(
    `${API_BASE}/screener/technicals?${new URLSearchParams({ ticker }).toString()}`,
    { signal },
  );

/** Per-company credit/distress verdict (band, reasons, solvency signals, market spreads) for one ticker. */
export const getInstrumentCreditRisk = (ticker: string, signal?: AbortSignal) =>
  fetchJson<InstrumentCreditRisk>(
    `${API_BASE}/screener/credit-risk?${new URLSearchParams({ ticker }).toString()}`,
    { signal },
  );

/**
 * Sharpe, volatility, annualised return and worst fall over 3/5/10-year
 * windows for each ticker (allotmint#10607, engine in allotmint-pro#724).
 * Rejects with status 402 when the deployment lacks the engine. Uses stored
 * prices only unless `fetchMissing` is set.
 */
export const getScreenerRiskReturn = (
  tickers: string[],
  options: { years?: number[]; fetchMissing?: boolean } = {},
  signal?: AbortSignal,
) => {
  const params = new URLSearchParams({ tickers: tickers.join(",") });
  if (options.years?.length) params.set("years", options.years.join(","));
  if (options.fetchMissing) params.set("fetch_missing", "true");
  return fetchJson<ScreenerRiskReturn>(
    `${API_BASE}/screener/risk-return?${params.toString()}`,
    { signal },
  );
};

/**
 * Outcome of the screener capability probe. `temporarily-unavailable` means
 * the probe could not tell either way (network failure, timeout, 5xx, or any
 * other unexpected status) -- distinct from `unavailable`, which is the
 * definitive 402 "not in this deployment" answer (#7349).
 */
export type ScreenerAvailability =
  | "available"
  | "unavailable"
  | "temporarily-unavailable";

/**
 * Cheap up-front probe for whether the screener is available in this
 * deployment (i.e. the paid screener package is installed), without running
 * a real screen. `GET /screener/available` answers 200 when it is and HTTP
 * 402 when it is gated (require_core() in backend/routes/screener.py); it
 * replaces an earlier empty-`tickers` probe of `/screener` that logged a
 * spurious 400 on every visit (#12210). Anything other than a 200 or 402 --
 * no status at all (network error, timeout), a 5xx, or another 4xx such as
 * 401/403/429 -- means the answer is unknown and is reported as
 * `temporarily-unavailable` rather than optimistically
 * `available` (#7349). A 401 additionally triggers the app-wide sign-out via
 * UNAUTHORIZED_EVENT, so the page state there is moot. Used to gate the
 * screener UI before the user fills in any filters (#7221).
 */
export const checkScreenerAvailable = async (
  signal?: AbortSignal,
): Promise<ScreenerAvailability> => {
  try {
    await fetchJson<{ available: boolean }>(`${API_BASE}/screener/available`, {
      signal,
    });
    return "available";
  } catch (e) {
    const status = (e as { status?: number } | undefined)?.status;
    if (status === 402) return "unavailable";
    return "temporarily-unavailable";
  }
};

export const searchInstruments = (
  query: string,
  sector?: string,
  region?: string,
  signal?: AbortSignal,
) => {
  const trimmed = query.trim();
  if (!/^[\w\s.-]{1,64}$/.test(trimmed)) {
    return Promise.reject(new Error("Invalid query"));
  }
  const params = new URLSearchParams({ q: trimmed });
  if (sector && /^[A-Za-z\s]{1,64}$/.test(sector)) params.set("sector", sector);
  if (region && /^[A-Za-z\s]{1,64}$/.test(region)) params.set("region", region);
  return fetchJson<{
    ticker: string;
    name: string;
    sector?: string;
    region?: string;
  }[]>(`${API_BASE}/instrument/search?${params.toString()}`, { signal });
};

/**
 * Fetch price/position detail for a single instrument.
 *
 * The backend returns a list of daily prices and the positions where the
 * instrument is held across portfolios. This is used by the instrument detail
 * view to show recent performance alongside who owns the asset.
 *
 * @param ticker e.g. "VWRL.L"
 * @param days   rolling window (default 365)
 */
export const getInstrumentDetail = (
  ticker: string,
  days = 365,
  signal?: AbortSignal,
) =>
  fetchJson<InstrumentDetail>(
    `${API_BASE}/instrument/?ticker=${encodeURIComponent(
      ticker
    )}&days=${days}&format=json`,
    { signal },
  );

/**
 * Local / FX / cross-term split of an instrument's GBP price return over the
 * last ``days`` calendar days (0 = all history), from stored data only (#9776).
 */
export const getInstrumentFxSplit = (
  ticker: string,
  days = 365,
  signal?: AbortSignal,
) =>
  fetchJson<FxReturnSplit>(
    `${API_BASE}/instrument/fx-split?ticker=${encodeURIComponent(ticker)}&days=${days}`,
    { signal },
  );

export const getInstrumentIntraday = (
  ticker: string,
  signal?: AbortSignal,
) =>
  fetchJson<{ ticker: string; prices: { timestamp: string; close: number }[] }>(
    `${API_BASE}/instrument/intraday?ticker=${encodeURIComponent(ticker)}`,
    { signal },
  );

/**
 * Retry `attempt` up to `maxAttempts` times on HTTP 429 responses using
 * exponential backoff. If the server provides a `Retry-After` header it takes
 * precedence. Shared by {@link fetchInstrumentDetailWithRetry} and
 * {@link fetchInstrumentBatchWithRetry} so the two endpoints' 429 handling
 * can't drift apart.
 */
async function retryOn429<T>(
  attempt: () => Promise<T>,
  signal?: AbortSignal,
  maxAttempts = 3,
): Promise<T> {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      return await attempt();
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      const status = (err as any).status;
      if (status !== 429 && !err.message.includes("HTTP 429")) {
        throw err;
      }
      if (i === maxAttempts - 1) {
        throw err;
      }

      // Prefer server-provided Retry-After header over exponential backoff
      let delay: number | undefined;
      const retryAfter =
        (err as any).headers?.get?.("Retry-After") ??
        (err as any).response?.headers?.get?.("Retry-After");
      if (retryAfter) {
        const seconds = Number(retryAfter);
        if (!Number.isNaN(seconds)) {
          delay = seconds * 1000;
        } else {
          const dateMs = Date.parse(retryAfter);
          if (!Number.isNaN(dateMs)) delay = dateMs - Date.now();
        }
      }
      if (delay == null || delay <= 0) {
        delay = 500 * 2 ** i;
      }
      delay += Math.random() * 100;

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(resolve, delay);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timeout);
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
    }
  }
  // If all retries exhausted without success
  throw new Error("HTTP 429 – Too Many Requests");
}

/**
 * Wrapper around {@link getInstrumentDetail} with basic retry logic for rate limits.
 * Retries up to `maxAttempts` times on HTTP 429 responses using exponential
 * backoff. If the server provides a `Retry-After` header it takes precedence.
 */
export function fetchInstrumentDetailWithRetry(
  ticker: string,
  days = 365,
  signal?: AbortSignal,
  maxAttempts = 3,
): Promise<InstrumentDetail> {
  return retryOn429(() => getInstrumentDetail(ticker, days, signal), signal, maxAttempts);
}

export interface InstrumentBatchEntry {
  prices: unknown;
  mini?: InstrumentDetailMini;
}

export interface InstrumentBatchResponse {
  instruments: Record<string, InstrumentBatchEntry>;
  empty: string[];
  unknown: string[];
}

/**
 * Fetch price history for many tickers in one request (GET /instrument/batch).
 *
 * Response buckets `instruments` (resolved, has prices), `empty` (resolved,
 * no rows) and `unknown` (does not resolve) partition the de-duplicated
 * `tickers` list -- see the endpoint's docstring for the full contract.
 * `mini` is omitted from every entry unless `includeMini` is set.
 */
export const getInstrumentBatch = (
  tickers: string[],
  days = 365,
  includeMini = false,
  signal?: AbortSignal,
) =>
  fetchJson<InstrumentBatchResponse>(
    `${API_BASE}/instrument/batch?tickers=${encodeURIComponent(
      tickers.join(","),
    )}&days=${days}&include_mini=${includeMini}`,
    { signal },
  );

/** {@link getInstrumentBatch} with the same 429 retry/backoff policy as {@link fetchInstrumentDetailWithRetry}. */
export function fetchInstrumentBatchWithRetry(
  tickers: string[],
  days = 365,
  includeMini = false,
  signal?: AbortSignal,
  maxAttempts = 3,
): Promise<InstrumentBatchResponse> {
  return retryOn429(
    () => getInstrumentBatch(tickers, days, includeMini, signal),
    signal,
    maxAttempts,
  );
}


export const getTimeseries = (ticker: string, exchange = "L") =>
  fetchJson<PriceEntry[]>(`${API_BASE}/timeseries/edit?ticker=${encodeURIComponent(ticker)}&exchange=${encodeURIComponent(exchange)}`);

export const saveTimeseries = (ticker: string, exchange: string, rows: PriceEntry[]) =>
  fetchJson<{ status: string; rows: number }>(`${API_BASE}/timeseries/edit?ticker=${encodeURIComponent(ticker)}&exchange=${encodeURIComponent(exchange)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(rows),
  });

export const moveTimeseries = (ticker: string, sourceExchange: string, destinationExchange: string) =>
  fetchJson<{ status: string; rows: number; ticker: string; exchange: string }>(
    `${API_BASE}/timeseries/edit/move?ticker=${encodeURIComponent(ticker)}&source_exchange=${encodeURIComponent(sourceExchange)}&destination_exchange=${encodeURIComponent(destinationExchange)}`,
    { method: "POST" },
  );

export interface SeriesReference {
  kind: "holding" | "transaction";
  owner: string;
  account: string;
}

export interface SeriesReferences {
  ticker: string;
  exchange: string;
  exists: boolean;
  references: SeriesReference[];
  has_metadata: boolean;
  orphaned: boolean;
  can_delete: boolean;
}

export const getSeriesReferences = (ticker: string, exchange: string) =>
  fetchJson<SeriesReferences>(
    `${API_BASE}/timeseries/edit/references?ticker=${encodeURIComponent(ticker)}&exchange=${encodeURIComponent(exchange)}`,
  );

export const deleteTimeseries = (ticker: string, exchange: string) =>
  fetchJson<{ status: string; rows: number; ticker: string; exchange: string }>(
    `${API_BASE}/timeseries/edit?ticker=${encodeURIComponent(ticker)}&exchange=${encodeURIComponent(exchange)}`,
    { method: "DELETE" },
  );

export const getInstrumentMetadata = (ticker: string, exchange: string) =>
  fetchJson<(InstrumentMetadata & Record<string, unknown>) | null>(
    `${API_BASE}/instrument/admin/${encodeURIComponent(exchange)}/${encodeURIComponent(ticker)}`,
  );

/**
 * Data Admin, Instrument Admin and Data Quality list every instrument file or
 * cached series. The backend caches those scans and warms them at startup
 * (#10754). While the warm-up is still running, the pages' `*Scan` reads below
 * get back only what is already cached plus {@link ADMIN_CACHE_WARMING_HEADER},
 * so they render at once and re-poll until the list is complete. A cold scan
 * still happens when the warm-up is off or failed, and can take longer than
 * the default 30s on the full dataset; the longer timeout covers that.
 */
export const ADMIN_SCAN_TIMEOUT_MS = 120_000;

/** Set by the admin scans when the result is partial because the warm-up is still running. */
export const ADMIN_CACHE_WARMING_HEADER = "X-Admin-Cache-Warming";

/** An admin scan result, and whether it is partial because the startup warm-up is still running. */
export type AdminScan<T> = { data: T; warming: boolean };

const fetchAdminScan = async <T,>(path: string, params = new URLSearchParams()): Promise<AdminScan<T>> => {
  params.set("partial", "true");
  const { data, headers } = await fetchJsonWithHeaders<T>(
    `${API_BASE}${path}?${params.toString()}`,
    {},
    ADMIN_SCAN_TIMEOUT_MS,
  );
  return { data, warming: headers.get(ADMIN_CACHE_WARMING_HEADER) === "true" };
};

/** Data Admin's series list; partial while the backend's startup warm-up runs. */
export const listTimeseriesScan = () => fetchAdminScan<TimeseriesSummary[]>("/timeseries/admin");

export const listTimeseries = () =>
  fetchJson<TimeseriesSummary[]>(`${API_BASE}/timeseries/admin`, {}, ADMIN_SCAN_TIMEOUT_MS);

export const refetchTimeseries = (ticker: string, exchange: string) =>
  fetchJson<{ status: string; rows: number }>(
    `${API_BASE}/timeseries/admin/${encodeURIComponent(ticker)}/${encodeURIComponent(exchange)}/refetch`,
    { method: "POST" },
  );

export const rebuildTimeseriesCache = (ticker: string, exchange: string) =>
  fetchJson<{ status: string; rows: number }>(
    `${API_BASE}/timeseries/admin/${encodeURIComponent(ticker)}/${encodeURIComponent(exchange)}/rebuild_cache`,
    { method: "POST" },
  );

// Data explorer (read-only browsing of the backend data/ area)
export const listDataExplorerDirectory = (path: string = "") =>
  fetchJson<DataExplorerDirectory>(
    `${API_BASE}/data-explorer/tree?path=${encodeURIComponent(path)}`,
  );

export const getDataExplorerFile = (path: string) =>
  fetchJson<DataExplorerFile>(
    `${API_BASE}/data-explorer/file?path=${encodeURIComponent(path)}`,
  );

// Instrument metadata admin
export const listInstrumentMetadata = () =>
  fetchJson<InstrumentMetadata[]>(`${API_BASE}/instrument/admin`, {}, ADMIN_SCAN_TIMEOUT_MS);

/** Instrument Admin's list; partial while the backend's startup warm-up runs. */
export const listInstrumentMetadataScan = () => fetchAdminScan<InstrumentMetadata[]>("/instrument/admin");

export const listInstrumentGroups = () =>
  fetchJson<string[]>(`${API_BASE}/instrument/admin/groups`);

export const listInstrumentGroupingDefinitions = () =>
  fetchJson<InstrumentGroupDefinition[]>(`${API_BASE}/instrument/admin/groupings`);

type InstrumentGroupMutationResponse = {
  status: string;
  group: string;
  groups: string[];
};

export const createInstrumentGroup = (name: string) =>
  fetchJson<InstrumentGroupMutationResponse>(`${API_BASE}/instrument/admin/groups`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });

export const assignInstrumentGroup = (ticker: string, exchange: string, group: string) =>
  fetchJson<InstrumentGroupMutationResponse>(
    `${API_BASE}/instrument/admin/${encodeURIComponent(exchange)}/${encodeURIComponent(ticker)}/group`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ group }),
    },
  );

export const clearInstrumentGroup = (ticker: string, exchange: string) =>
  fetchJson<{ status: string }>(
    `${API_BASE}/instrument/admin/${encodeURIComponent(exchange)}/${encodeURIComponent(ticker)}/group`,
    {
      method: "DELETE",
    },
  );

// `allowForeignIsin` confirms an ISIN whose country prefix does not fit the
// exchange (e.g. an Irish UCITS ETF on Xetra); without it the backend answers
// 422 for such an ISIN change (#9609).
const instrumentAdminUrl = (ticker: string, exchange: string, allowForeignIsin = false) =>
  `${API_BASE}/instrument/admin/${encodeURIComponent(exchange)}/${encodeURIComponent(ticker)}` +
  (allowForeignIsin ? "?allow_foreign_isin=true" : "");

export const createInstrumentMetadata = (
  ticker: string,
  exchange: string,
  payload: InstrumentMetadata,
  allowForeignIsin = false,
) =>
  fetchJson<InstrumentMetadata>(
    instrumentAdminUrl(ticker, exchange, allowForeignIsin),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );

export const updateInstrumentMetadata = (
  ticker: string,
  exchange: string,
  payload: InstrumentMetadata,
  allowForeignIsin = false,
) =>
  fetchJson<InstrumentMetadata>(
    instrumentAdminUrl(ticker, exchange, allowForeignIsin),
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );

/**
 * Save an instrument's asset class (#9495): merges into its existing metadata,
 * or creates the metadata when the instrument has none yet.
 *
 * The PUT body is deliberately `{ asset_class }` only. The backend handler
 * (`PUT /instrument/admin/{exchange}/{ticker}` in
 * `backend/routes/instrument_admin.py`) is a **merge**, not a replace: it
 * loads the stored record and overwrites only the keys present in the body,
 * so `name`, `sector` and every other field survive. Sending the full record
 * from here instead would introduce a read-modify-write race. The merge
 * contract is pinned by
 * `tests/backend/test_instrument_admin.py::test_update_instrument_merges_partial_body`
 * and
 * `tests/backend/routes/test_instrument_admin.py::test_update_instrument_merges_asset_class_only`.
 *
 * The 404 fallback creates the metadata via POST; the payload's
 * `ticker: \`${ticker}.${exchange}\`` shape matches the backend's
 * `create_instrument` contract, which rejects any other `ticker` with 400
 * "Ticker mismatch". `create_instrument` does not validate `exchange`, so it
 * must be sent equal to the path segment (as here) to keep the stored record
 * consistent. Pinned by
 * `tests/backend/test_instrument_admin.py::test_create_instrument_accepts_set_asset_class_fallback_payload`.
 */
export const setInstrumentAssetClass = async (
  ticker: string,
  exchange: string,
  assetClass: string,
  name?: string | null,
): Promise<void> => {
  try {
    await fetchJson(instrumentAdminUrl(ticker, exchange), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ asset_class: assetClass }),
    });
  } catch (error) {
    if ((error as { status?: number }).status !== 404) throw error;
    await createInstrumentMetadata(ticker, exchange, {
      ticker: `${ticker}.${exchange}`,
      exchange,
      name: name || ticker,
      asset_class: assetClass,
    });
  }
};

export type InstrumentMetadataRefreshResponse = {
  status: string;
  metadata: InstrumentMetadata & Record<string, unknown>;
  changes: Record<string, { from: unknown; to: unknown }>;
};

export const refreshInstrumentMetadata = (
  ticker: string,
  exchange: string,
) =>
  fetchJson<InstrumentMetadataRefreshResponse>(
    `${API_BASE}/instrument/admin/${encodeURIComponent(exchange)}/${encodeURIComponent(ticker)}/refresh`,
    {
      method: "POST",
    },
  );

/** Saved Morningstar SecId, looked up by ISIN and saved when not yet known. */
export const resolveMorningstarId = (ticker: string, exchange: string) =>
  fetchJson<{ status: string; morningstar_id: string | null }>(
    `${API_BASE}/instrument/admin/${encodeURIComponent(exchange)}/${encodeURIComponent(ticker)}/morningstar-id`,
    { method: "POST" },
  );

export const confirmInstrumentMetadata = (
  ticker: string,
  exchange: string,
) =>
  fetchJson<InstrumentMetadataRefreshResponse>(
    `${API_BASE}/instrument/admin/${encodeURIComponent(exchange)}/${encodeURIComponent(ticker)}/refresh`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preview: false }),
    },
  );


export const getTransactions = async (params: {
  owner?: string;
  account?: string;
  start?: string;
  end?: string;
  type?: string;
  ticker?: string;
  /** "base" ignores exchange suffixes, so `VOD.L` also matches `VOD`; default exact. */
  ticker_match?: "exact" | "base";
}) => {
  const query = new URLSearchParams();
  if (params.owner) query.set("owner", params.owner);
  if (params.account) query.set("account", params.account);
  if (params.start) query.set("start", params.start);
  if (params.end) query.set("end", params.end);
  if (params.type) query.set("type", params.type);
  if (params.ticker) query.set("ticker", params.ticker);
  if (params.ticker_match) query.set("ticker_match", params.ticker_match);
  const qs = query.toString();
  return transactionsContractSchema.parse(
    await fetchJson<Transaction[]>(`${API_BASE}/transactions${qs ? `?${qs}` : ""}`),
  );
};

/** Latest recorded transaction date per account (lower-case key), no full ledger (#12204). */
export const getLatestTransactionDates = async (
  owner: string,
  onOrBefore: string,
): Promise<Record<string, string>> => {
  const query = new URLSearchParams({ owner, on_or_before: onOrBefore });
  const body = await fetchJson<{ latest?: Record<string, string> }>(
    `${API_BASE}/transactions/latest-dates?${query.toString()}`,
  );
  return body?.latest ?? {};
};

export interface CreateTransactionPayload {
  owner: string;
  account: string;
  ticker: string;
  date: string;
  price_gbp: number;
  units: number;
  reason: string;
  /** Omit on update to keep the stored type. */
  type?: "BUY" | "SELL";
  fees?: number;
  comments?: string;
}

export interface ManualHoldingPayload {
  owner: string;
  account: string;
  ticker: string;
  value_gbp?: number;
  units?: number;
  price_gbp?: number;
  currency?: string;
  /** ISO date for the offsetting transaction; omit for an opening balance. */
  date?: string;
  /** Return the would-be transaction without writing it. */
  dry_run?: boolean;
  /** Save even though the price looks like a pence/pounds mix-up. */
  confirm_price?: boolean;
}

export interface ManualHoldingPriceWarning {
  latest_price_gbp: number;
  ratio: number;
  suggested_price_gbp: number;
  message: string;
}

export interface ManualHoldingResult {
  status: string;
  owner: string;
  account: string;
  holding: Record<string, unknown>;
  /** Units held before the change (present on current backends). */
  units_before?: number;
  transaction?: {
    type: string;
    ticker: string;
    date: string;
    units: number;
    price_gbp: number;
  } | null;
  price_warning?: ManualHoldingPriceWarning | null;
}

export interface ManualHoldingAccount {
  account_type: string;
  display_name?: string;
  isa_kind?: string;
  currency: string;
  holdings: Array<Record<string, unknown>>;
  holding_count: number;
}

export const createTransaction = (payload: CreateTransactionPayload) =>
  fetchJson<Transaction>(`${API_BASE}/transactions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

export const createManualHolding = (payload: ManualHoldingPayload) =>
  fetchJson<ManualHoldingResult>(`${API_BASE}/holdings/manual`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

export const getManualHoldings = (owner: string) =>
  fetchJson<{ owner: string; accounts: ManualHoldingAccount[] }>(
    `${API_BASE}/holdings/manual?owner=${encodeURIComponent(owner)}`,
  );

export const updateTransaction = (id: string, payload: CreateTransactionPayload) =>
  fetchJson<Transaction>(`${API_BASE}/transactions/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

/** Split a transaction in two; `units` is the size of the first part. */
export const splitTransaction = (id: string, units: number) =>
  fetchJson<{ status: string; transactions: Transaction[] }>(
    `${API_BASE}/transactions/${encodeURIComponent(id)}/split`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ units }),
    },
  );

/**
 * Split a booked dividend with no ticker into per-holding rows (#10060).
 * The parts may not add up to more than the dividend; any rest stays unlinked.
 */
export const attributeDividend = (
  id: string,
  parts: { ticker: string; amount_minor: number }[],
) =>
  fetchJson<{ status: string; transactions: Transaction[] }>(
    `${API_BASE}/transactions/${encodeURIComponent(id)}/attribute-dividend`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parts }),
    },
  );

export const deleteTransaction = (id: string) =>
  fetchJson<{ status: string }>(`${API_BASE}/transactions/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });

export const getDividends = (params?: {
  owner?: string;
  account?: string;
  start?: string;
  end?: string;
  ticker?: string;
}) => {
  const query = new URLSearchParams();
  if (params?.owner) query.set("owner", params.owner);
  if (params?.account) query.set("account", params.account);
  if (params?.start) query.set("start", params.start);
  if (params?.end) query.set("end", params.end);
  if (params?.ticker) query.set("ticker", params.ticker);
  const qs = query.toString();
  return fetchJson<Transaction[]>(`${API_BASE}/dividends${qs ? `?${qs}` : ""}`);
};

/** Return/volatility of the group, each member and each of their accounts. */
export const getGroupRiskReturn = (slug: string, days = 365) =>
  fetchJson<GroupRiskReturn>(
    `${API_BASE}/performance-group/${encodeURIComponent(slug)}/risk-return?days=${days}`,
  );

/** Return/volatility of a benchmark index (e.g. ^FTSE) or ticker over ``days``. */
export const getBenchmarkRiskReturn = (ticker: string, days = 365) =>
  fetchJson<BenchmarkRiskReturn>(
    `${API_BASE}/risk-return/benchmark?${new URLSearchParams({ ticker, days: String(days) })}`,
  );

/** Retrieve recent alert messages from backend. */
export const getAlerts = () => fetchJson<Alert[]>(`${API_BASE}/alerts/`);

/** Retrieve reminder nudges generated by the backend. */
export const getNudges = () => fetchJson<Nudge[]>(`${API_BASE}/nudges/`);

/**
 * Alert Settings saved under the signed-in identity (#12080). Thresholds are
 * fractions (0.1 is 10%): `threshold` flags a holding that far from cost (0
 * is off); `drawdown_threshold` reports the portfolio that far below its
 * 12-month high (null is off). `owners` are the portfolios they apply to, or
 * null when the owner list couldn't be read.
 */
export interface AlertSettingsResponse {
  threshold: number;
  drawdown_threshold: number | null;
  owners: string[] | null;
}

/** The Alert Settings fields to change; fields left out keep their saved value. */
export interface AlertSettingsUpdate {
  threshold?: number;
  drawdown_threshold?: number | null;
}

/** Retrieve the alert settings for the signed-in identity. */
export const getAlertThreshold = (identity: string) =>
  fetchJson<AlertSettingsResponse>(`${API_BASE}/alert-thresholds/${identity}`);

/** Update the alert settings for the signed-in identity. */
export const setAlertThreshold = (identity: string, update: AlertSettingsUpdate) =>
  fetchJson<AlertSettingsResponse>(`${API_BASE}/alert-thresholds/${identity}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
  });

export type PriceTriggerCondition = "above" | "below";
export type PriceTriggerMode = "once" | "continuous";

export interface PriceTrigger {
  id: string;
  ticker: string;
  condition: PriceTriggerCondition;
  /** Target price in GBP. */
  price: number;
  mode: PriceTriggerMode;
  enabled: boolean;
  note: string | null;
  created_at: string;
  last_triggered_at: string | null;
  last_triggered_price: number | null;
  trigger_count: number;
}

export type PriceTriggerInput = Pick<
  PriceTrigger,
  "ticker" | "condition" | "price" | "mode"
> & { note?: string | null; enabled?: boolean };

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** List the price triggers configured for an identity. */
export const getPriceTriggers = (user: string) =>
  fetchJson<PriceTrigger[]>(`${API_BASE}/price-triggers/${encodeURIComponent(user)}`);

/** Create a price trigger. */
export const createPriceTrigger = (user: string, trigger: PriceTriggerInput) =>
  fetchJson<PriceTrigger>(
    `${API_BASE}/price-triggers/${encodeURIComponent(user)}`,
    jsonInit("POST", trigger),
  );

/** Amend a price trigger; only the supplied fields change. */
export const updatePriceTrigger = (
  user: string,
  id: string,
  changes: Partial<PriceTriggerInput>,
) =>
  fetchJson<PriceTrigger>(
    `${API_BASE}/price-triggers/${encodeURIComponent(user)}/${encodeURIComponent(id)}`,
    jsonInit("PATCH", changes),
  );

/** Delete a price trigger. */
export const deletePriceTrigger = (user: string, id: string) =>
  fetchJson<{ status: string; trigger: PriceTrigger }>(
    `${API_BASE}/price-triggers/${encodeURIComponent(user)}/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );

// Saved watchlists (#10713): one copy per user on the server, so they follow
// the user across browsers and devices. lib/watchlistSync.ts does the syncing.

export type SavedWatchlists = {
  /** Opaque id of the signed-in user (a hash, never the email); null with no identity. */
  owner: string | null;
  /** 0 when nothing is saved; a save must name the revision it was based on. */
  revision: number;
  /** Null until the user's lists are first saved. */
  state: WatchlistsState | null;
};

export const getSavedWatchlists = (): Promise<SavedWatchlists> =>
  fetchJson<SavedWatchlists>(`${API_BASE}/watchlists`);

/**
 * Replace the saved watchlists. Rejects with status 409 when `revision` is no
 * longer current (another tab or device saved first); the error's
 * `body.current` then holds the saved `{ revision, state }`.
 */
export const putSavedWatchlists = (
  state: WatchlistsState,
  revision: number,
): Promise<{ revision: number; state: WatchlistsState }> =>
  fetchJson<{ revision: number; state: WatchlistsState }>(
    `${API_BASE}/watchlists`,
    jsonInit("PUT", { revision, state }),
  );

// Last visit to a group dashboard (#11195): one record per signed-in user on
// the server, so the since-last-visit digest follows the user, not the browser.

export type LastVisit = {
  /** False with no signed-in user or in a demo session: keep the visit locally. */
  stored: boolean;
  /** UTC ISO instant of the visit the digest compares against; null on a first visit. */
  previous: string | null;
  current: string | null;
};

/**
 * Record a visit to `slug` now and return the advanced record. `seed` is the
 * browser's old localStorage record, used only when the server has none yet.
 */
export const recordLastVisit = (
  slug: string,
  seed?: { previous: string | null; current: string },
): Promise<LastVisit> =>
  fetchJson<LastVisit>(
    `${API_BASE}/last-visit/${encodeURIComponent(slug)}`,
    jsonInit("POST", seed ? { seed } : {}),
  );

/** Mark everything up to now as seen for `slug` (the digest was dismissed). */
export const dismissLastVisit = (slug: string): Promise<LastVisit> =>
  fetchJson<LastVisit>(`${API_BASE}/last-visit/${encodeURIComponent(slug)}/dismiss`, {
    method: "POST",
  });

export type InstrumentNoteStance = "bullish" | "bearish" | "neutral";

export interface InstrumentNote {
  id: string;
  ticker: string;
  stance: InstrumentNoteStance;
  text: string;
  /** GBP price when the note was written, if known. */
  price: number | null;
  created_at: string;
}

export type InstrumentNoteInput = Pick<InstrumentNote, "ticker" | "stance" | "text"> & {
  price?: number | null;
};

/** List an identity's research notes for one ticker, newest first. */
export const getInstrumentNotes = (user: string, ticker: string) =>
  fetchJson<InstrumentNote[]>(
    `${API_BASE}/instrument-notes/${encodeURIComponent(user)}?ticker=${encodeURIComponent(ticker)}`,
  );

/** Add a research note. Notes are not editable once saved. */
export const createInstrumentNote = (user: string, note: InstrumentNoteInput) =>
  fetchJson<InstrumentNote>(
    `${API_BASE}/instrument-notes/${encodeURIComponent(user)}`,
    jsonInit("POST", note),
  );

/** Delete a research note. */
export const deleteInstrumentNote = (user: string, id: string) =>
  fetchJson<{ status: string; note: InstrumentNote }>(
    `${API_BASE}/instrument-notes/${encodeURIComponent(user)}/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );

export interface PushSubscriptionJSON {
  endpoint?: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

/** Store a push subscription for an owner. */
export const savePushSubscription = (
  owner: string,
  sub: PushSubscriptionJSON,
) =>
  fetchJson(`${API_BASE}/alerts/push-subscription/${owner}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sub),
  });

/** Remove the push subscription for an owner. */
export const deletePushSubscription = (owner: string) =>
  fetchJson(`${API_BASE}/alerts/push-subscription/${owner}`, {
    method: "DELETE",
  });

/** Subscribe a user to reminder nudges or update frequency. */
export const subscribeNudges = (user: string, frequency: number) => {
  const freq = Math.min(Math.max(Math.round(frequency), 1), 30);
  return fetchJson(`${API_BASE}/nudges/subscribe`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user, frequency: freq }),
  });
};

/** Snooze nudges for a user for ``days`` days. */
export const snoozeNudges = (user: string, days: number) =>
  fetchJson(`${API_BASE}/nudges/snooze`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user, days }),
  });

// Backwards compatibility aliases
export const getAlertSettings = getAlertThreshold;
export const setAlertSettings = setAlertThreshold;

/** Retrieve trading signals generated by the backend. */
export const getTradingSignals = () =>
  fetchJson<TradingSignal[]>(`${API_BASE}/trading-agent/signals`);

/**
 * Fetch `/trading-agent/signals/report`, falling back to the plain signals
 * list when the backend predates that endpoint (404) so a frontend deployed
 * ahead of the backend still renders the Trading page. `blocked` is then
 * left undefined, i.e. "not reported" rather than "none blocked".
 */
const getTradingSignalsReport = async (): Promise<
  Pick<TradingPageData, "signals" | "blocked">
> => {
  try {
    return await fetchJson<TradingSignalsReport>(
      `${API_BASE}/trading-agent/signals/report`,
    );
  } catch (err) {
    if ((err as { status?: number } | undefined)?.status !== 404) throw err;
    return { signals: await getTradingSignals() };
  }
};

/**
 * Retrieve the signals, the ones compliance blocked, and the active thresholds
 * that produced them. Blocked signals let the page tell "blocked by
 * compliance" apart from "no threshold crossed" (#9453).
 */
export const getTradingPageData = async (): Promise<TradingPageData> => {
  const [report, settings] = await Promise.all([
    getTradingSignalsReport(),
    fetchJson<TradingAgentSettings>(`${API_BASE}/trading-agent/settings`),
  ]);
  return { signals: report.signals, blocked: report.blocked, settings };
};

// A run reads five years of closes per holding and, when a model is configured,
// investigates the flagged ones -- far slower than an ordinary request.
const TREND_WATCH_RUN_TIMEOUT_MS = 10 * 60 * 1000;

/** The latest trend-watch report for an owner, or null before the first run (#10476). */
export const getTrendWatchLatest = async (
  owner: string,
): Promise<TrendWatchReport | null> => {
  try {
    return await fetchJson<TrendWatchReport>(
      `${API_BASE}/trend-watch/${encodeURIComponent(owner)}/latest`,
    );
  } catch (err) {
    if ((err as { status?: number } | undefined)?.status === 404) return null;
    throw err;
  }
};

/** Run trend watch for an owner now; returns the stored report. */
export const runTrendWatch = (owner: string) =>
  fetchJson<TrendWatchReport>(
    `${API_BASE}/trend-watch/${encodeURIComponent(owner)}/run`,
    { method: "POST" },
    TREND_WATCH_RUN_TIMEOUT_MS,
  );

/** Mark a holding as a deliberate long-term or residual position (or undo it). */
export const setTrendWatchMute = (owner: string, ticker: string, muted: boolean) =>
  fetchJson<{ mutes: string[] }>(
    `${API_BASE}/trend-watch/${encodeURIComponent(owner)}/mutes/${encodeURIComponent(ticker)}`,
    jsonInit("PUT", { muted }),
  );

/** Retrieve compliance warnings for an owner */
export const getCompliance = (owner: string) =>
  fetchJson<ComplianceResult>(`${API_BASE}/compliance/${owner}`);

/** Validate a proposed trade for an owner */
export const validateTrade = (tx: Transaction) =>
  fetchJson<ComplianceResult>(`${API_BASE}/compliance/validate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(tx),
  });

/** Alias for compatibility with newer API naming */
export const complianceForOwner = getCompliance;

/** Fetch transactions with compliance warnings */
export const getTransactionsWithCompliance = (
  owner: string,
  opts: { ticker?: string; account?: string } = {},
) => {
  const params = new URLSearchParams({ owner });
  if (opts.ticker) params.set("ticker", opts.ticker);
  if (opts.account) params.set("account", opts.account);
  return fetchJson<{ transactions: TransactionWithCompliance[] }>(
    `${API_BASE}/transactions/compliance?${params.toString()}`,
  );
};

/** Virtual portfolio endpoints */
export const getVirtualPortfolios = () =>
  fetchJson<VirtualPortfolio[]>(`${API_BASE}/virtual-portfolios`);

export const getVirtualPortfolio = (id: number | string) =>
  fetchJson<VirtualPortfolio>(`${API_BASE}/virtual-portfolios/${id}`);

export const createVirtualPortfolio = (vp: VirtualPortfolio) =>
  fetchJson<VirtualPortfolio>(`${API_BASE}/virtual-portfolios`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(vp),
  });

export const updateVirtualPortfolio = (
  id: number | string,
  vp: VirtualPortfolio,
) =>
  fetchJson<VirtualPortfolio>(`${API_BASE}/virtual-portfolios/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(vp),
  });

export const deleteVirtualPortfolio = (id: number | string) =>
  fetchJson<{ status: string }>(`${API_BASE}/virtual-portfolios/${id}`, {
    method: "DELETE",
  });

// Shared in-flight-only `/config` fetch (cleared as soon as it settles, on
// either success or failure — see the `.finally` below). This is narrower
// than `getCachedGroupInstruments`'s cache above (`groupInstrumentCache`),
// which persists the *resolved value* indefinitely; that persistence is
// exactly what #7213 needs to avoid here, since a persistent cache would
// "cache a stale config across an intentional refresh" (one of #7213's own
// stated failure modes) whenever Support.tsx re-reads `/config` right after
// `updateConfig`. Every plain `getConfig()` call — ConfigContext's bootstrap
// effect, Support.tsx's re-reads — collapses onto whichever fetch is
// already in flight instead of starting its own. This is what most of the
// "/config fetched 4x per load" in #7213 turned out to be: React StrictMode
// double-invokes each mounting component's effects in dev, so
// ConfigContext's own single effect alone produced two of those four
// requests before this cache existed.
//
// A caller that passes its own `init` (main.tsx's Root, which needs to
// abort and retry the fetch on its own timeout — see MAX_CONFIG_FETCH_ATTEMPTS,
// #5073) is deliberately routed around the cache: folding a caller-owned
// AbortSignal into a fetch other callers are also awaiting would let one
// caller's abort/timeout reject everyone else's request too.
//
// Concurrent no-signal callers all resolve to the *same* parsed object by
// reference (not a fresh clone per caller). No current caller mutates it —
// callers only read config fields — but that is an invariant a future
// caller needs to keep, not something enforced here.
type ConfigParseResult = ReturnType<typeof configContractSchema.parse>;
/** GET /config/access: whether the caller is the deployment admin. */
export const getAccess = () =>
  fetchJson<{ is_admin: boolean }>(`${API_BASE}/config/access`);

let inFlightConfigFetch: Promise<ConfigParseResult> | null = null;

/** Retrieve backend configuration. */
export const getConfig = async <T = Record<string, unknown>>(
  init?: RequestInit,
) => {
  if (init) {
    return configContractSchema.parse(await fetchJson<T>(`${API_BASE}/config`, init));
  }
  if (!inFlightConfigFetch) {
    inFlightConfigFetch = fetchJson<T>(`${API_BASE}/config`)
      .then((raw) => configContractSchema.parse(raw))
      .finally(() => {
        inFlightConfigFetch = null;
      });
  }
  return inFlightConfigFetch;
};

/**
 * Persist configuration changes. Does not invalidate `inFlightConfigFetch`:
 * if a plain `getConfig()` call is already in flight the instant an update
 * lands, that caller joins the pre-update response rather than seeing the
 * new value. Narrow in practice — `Support.tsx` only re-reads `/config`
 * *after* `updateConfig` resolves, by which time nothing is left in flight —
 * but a future caller racing an update against a fresh page load should be
 * aware a stale value can still be joined here.
 */
export const updateConfig = (cfg: Record<string, unknown>) =>
  fetchJson<Record<string, unknown>>(`${API_BASE}/config`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cfg),
  });

export interface McpToolSwitch {
  name: string;
  description: string;
  enabled: boolean;
  /** The MCP server's reason the tool cannot work yet (e.g. a missing API key); null when it can. */
  not_configured?: string | null;
  /** The MCP toolset the tool belongs to; null for local tools and tools allotmint does not know. */
  toolset?: string | null;
}

/** An MCP toolset's admin on/off switch (``mcp.mcp_toolsets``); its tools are off while it is off. */
export interface McpToolsetSwitch {
  name: string;
  enabled: boolean;
}

export interface McpToolsResponse {
  tools: McpToolSwitch[];
  /** Absent from backends older than #8587, which have no toolset switches. */
  toolsets?: McpToolsetSwitch[];
  mcp_error: string | null;
}

/** Every chat assistant tool with its admin on/off switch (all on by default), grouped by toolset. */
export const getMcpTools = () => fetchJson<McpToolsResponse>(`${API_BASE}/config/mcp-tools`);

export const getUserConfig = (owner: string) =>
  fetchJson<UserConfig>(`${API_BASE}/user-config/${owner}`);

export const updateUserConfig = (owner: string, cfg: UserConfig) =>
  fetchJson<UserConfig>(`${API_BASE}/user-config/${owner}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cfg),
  });

export const getApprovals = async (owner: string) => {
  try {
    return await fetchJson<ApprovalsResponse>(
      `${API_BASE}/accounts/${owner}/approvals`,
    );
  } catch (err) {
    console.error("failed to fetch approvals for", owner, err);
    throw err;
  }
};

export const addApproval = async (
  owner: string,
  ticker: string,
  approved_on: string,
) => {
  if (!ticker) throw new Error("ticker is required");
  if (!approved_on) throw new Error("approved_on is required");
  try {
    return await fetchJson<ApprovalsResponse>(
      `${API_BASE}/accounts/${owner}/approvals`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticker, approved_on }),
      },
    );
  } catch (err) {
    console.error("failed to add approval for", owner, ticker, err);
    throw err;
  }
};

export const removeApproval = async (owner: string, ticker: string) => {
  try {
    return await fetchJson<ApprovalsResponse>(
      `${API_BASE}/accounts/${owner}/approvals`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticker }),
      },
    );
  } catch (err) {
    console.error("failed to remove approval for", owner, ticker, err);
    throw err;
  }
};

export const requestApproval = async (owner: string, ticker: string) => {
  if (!ticker) throw new Error("ticker is required");
  try {
    return await fetchJson<{ requests: { ticker: string; requested_on: string }[] }>(
      `${API_BASE}/accounts/${owner}/approval-requests`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticker }),
      },
    );
  } catch (err) {
    console.error("failed to request approval for", owner, ticker, err);
    throw err;
  }
};


/**
 * Execute a custom query against the backend.
 *
 * POSTs the query as a JSON body (with `format: "json"` so the backend
 * returns structured results rather than a file download) and unwraps the
 * `{ results: [...] }` envelope. This was previously a GET with query-string
 * params, which the backend rejected — see PR #7133. The integration tests in
 * `tests/unit/pages/CustomQuery.test.tsx` drive the real implementation
 * through the Run button and assert on the wire-level request, so a revert to
 * GET (or dropping `format: "json"`) fails the suite.
 *
 * Error handling (#7178) maps the HTTP status to an actionable message
 * (400/422 -> "Invalid query parameters", 5xx/other -> "Failed to run query")
 * instead of a misleading "Query not found" for every non-200 response. A 404
 * keeps the backend's own detail verbatim, since it can mean either a missing
 * saved query or invalid parameters (PR #7133). The original error is kept on
 * `cause` and its `status`/`code` are copied onto the thrown error so callers
 * that inspect `err.status` keep working.
 */
export const runCustomQuery = async (params: CustomQuery) => {
  try {
    const { results } = await fetchJson<{ results: Record<string, unknown>[] }>(
      `${API_BASE}/custom-query/run`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...params, format: "json" }),
      },
    );
    return results;
  } catch (err) {
    const status = (err as { status?: number } | undefined)?.status;
    const code = (err as { code?: string } | undefined)?.code;
    const detail =
      err instanceof Error && err.message ? err.message : "Unknown error";

    let message: string;
    if (status === 404) {
      // Keep the backend's detail verbatim: a 404 here is not always "saved
      // query missing" (see #7133). The generic HTTP fallback already reads
      // "... Not Found ...", so only a non-Error throw needs the default.
      message = err instanceof Error && err.message ? detail : "Query not found";
    } else if (status === 400 || status === 422) {
      message = `Invalid query parameters: ${detail}`;
    } else {
      message = `Failed to run query: ${detail}`;
    }

    const wrapped = new Error(message, { cause: err });
    if (typeof status === "number") (wrapped as any).status = status;
    if (code) (wrapped as any).code = code;
    throw wrapped;
  }
};

/** Persist a query definition on the backend. */
export const saveCustomQuery = (name: string, params: CustomQuery) =>
  // ``warning`` is set when the save fell back from cloud storage (#9958).
  fetchJson<{ id: string; storage?: string; warning?: string }>(
    `${API_BASE}/custom-query/save`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, ...params }),
    },
  );

/** List saved queries available on the backend. */
export function listSavedQueries(opts?: { detailed?: true }): Promise<SavedQuery[]>;
export function listSavedQueries(opts: { detailed: false }): Promise<string[]>;
export function listSavedQueries(opts: { detailed?: boolean } = {}) {
  const detailed = opts.detailed ?? true;
  if (detailed) {
    return fetchJson<SavedQuery[]>(`${API_BASE}/custom-query/saved?detailed=1`);
  }
  return fetchJson<string[]>(`${API_BASE}/custom-query/saved`);
}
/** Fetch Value at Risk metrics for an owner. */
export const getValueAtRisk = (
  owner: string,
  opts: { days?: number; confidence?: number; excludeCash?: boolean } = {},
) => {
  const params = new URLSearchParams();
  if (opts.days != null) params.set("days", String(opts.days));
  if (opts.confidence != null)
    params.set("confidence", String(opts.confidence));
  if (opts.excludeCash) params.set("exclude_cash", "1");
  const qs = params.toString();
  return fetchJson<ValueAtRiskResponse>(
    `${API_BASE}/var/${owner}${qs ? `?${qs}` : ""}`
  );
};

/** Trigger a backend recomputation of VaR for an owner. */
export const recomputeValueAtRisk = (
  owner: string,
  opts: { days?: number; confidence?: number } = {}
) => {
  const params = new URLSearchParams();
  if (opts.days != null) params.set("days", String(opts.days));
  if (opts.confidence != null)
    params.set("confidence", String(opts.confidence));
  const qs = params.toString();
  return fetchJson<{ owner: string; var: Record<string, number | null> }>(
    `${API_BASE}/var/${owner}/recompute${qs ? `?${qs}` : ""}`,
    { method: "POST" }
  );
};

/** Save the owner's asset-class targets (percent) and drift tolerance (pp). */
export const saveAllocationPolicy = (owner: string, policy: AllocationPolicy) =>
  fetchJson<AllocationPolicy>(`${API_BASE}/rebalance/${encodeURIComponent(owner)}/policy`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(policy),
  });

/** Drift against the stored policy plus per-account trade suggestions. */
export const getRebalancePlan = (owner: string, accountIds: string[] = [], targetsFrom?: string) => {
  // No ids means every account; otherwise the plan covers just those accounts.
  // ``targetsFrom`` measures the whole portfolio against another owner's targets.
  const params = new URLSearchParams();
  if (accountIds.length) params.set("accounts", accountIds.join(","));
  if (targetsFrom) params.set("targets_from", targetsFrom);
  const query = params.toString() ? `?${params.toString()}` : "";
  return fetchJson<RebalancePlan>(`${API_BASE}/rebalance/${encodeURIComponent(owner)}/plan${query}`);
};

/** Buy-only allocation of a new cash contribution into one account, aimed at one sleeve (default core). */
export const getNewCashPlan = (
  owner: string,
  amount: number,
  accountId: string,
  sleeveId?: string,
  accountIds: string[] = [],
) => {
  const params = new URLSearchParams({ amount: String(amount), account: accountId });
  if (sleeveId) params.set("sleeve", sleeveId);
  // Same scope as the plan: the target gaps come from just these accounts.
  if (accountIds.length) params.set("accounts", accountIds.join(","));
  return fetchJson<NewCashPlan>(
    `${API_BASE}/rebalance/${encodeURIComponent(owner)}/new-cash?${params.toString()}`,
  );
};

const strategiesUrl = (owner: string, id?: string, action?: string) =>
  [`${API_BASE}/strategies/${encodeURIComponent(owner)}`, id && encodeURIComponent(id), action]
    .filter(Boolean)
    .join("/");

/** Built-in and user strategies, plus the one last applied (#9653). */
export const getStrategies = (owner: string) => fetchJson<StrategyList>(strategiesUrl(owner));

/** Return/volatility of a strategy on its stand-in series over ``days``. */
export const getStrategyRiskReturn = (owner: string, id: string, days = 365) =>
  fetchJson<StrategyRiskReturn>(`${strategiesUrl(owner, id, "risk-return")}?days=${days}`);

/** Create a user strategy. */
export const createStrategy = (owner: string, strategy: StrategyInput) =>
  fetchJson<Strategy>(strategiesUrl(owner), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(strategy),
  });

/** Edit a user strategy; built-ins answer 403. */
export const updateStrategy = (owner: string, id: string, strategy: Partial<StrategyInput>) =>
  fetchJson<Strategy>(strategiesUrl(owner, id), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(strategy),
  });

/** Delete a user strategy; built-ins answer 403. */
export const deleteStrategy = (owner: string, id: string) =>
  fetchJson<{ status: string; id: string }>(strategiesUrl(owner, id), { method: "DELETE" });

/** Copy any strategy as a new, editable user strategy. */
export const duplicateStrategy = (owner: string, id: string, name?: string) =>
  fetchJson<Strategy>(strategiesUrl(owner, id, "duplicate"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(name ? { name } : {}),
  });

/** Make a strategy's weights the owner's target allocation. */
export const applyStrategy = (owner: string, id: string) =>
  fetchJson<{ policy: AllocationPolicy; active: ActiveStrategy | null }>(
    strategiesUrl(owner, id, "apply"),
    { method: "POST" },
  );

/** Replay a historical event against every strategy and the owner's portfolio (#9824). */
export const runStrategyStress = (
  owner: string,
  request: {
    event_id?: string;
    date?: string;
    horizons: string[];
    /** Saved what-if portfolios to show beside the portfolio (#12206). */
    scenario_ids?: string[];
  },
) =>
  fetchJson<StrategyStressResult>(`${strategiesUrl(owner)}/stress`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });

const scenariosUrl = (owner: string, id?: string) =>
  [`${API_BASE}/scenarios/${encodeURIComponent(owner)}`, id && encodeURIComponent(id)]
    .filter(Boolean)
    .join("/");

/** Saved what-if portfolios of an owner (#12206). Hypothetical, never real holdings. */
export const listSavedScenarios = (owner: string) =>
  fetchJson<{ scenarios: SavedScenario[] }>(scenariosUrl(owner));

export const saveScenario = (
  owner: string,
  body: { name: string; holdings: SavedScenarioHolding[] },
) =>
  fetchJson<SavedScenario>(scenariosUrl(owner), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export const deleteSavedScenario = (owner: string, id: string) =>
  fetchJson<{ status: string; id: string }>(scenariosUrl(owner, id), { method: "DELETE" });

const sleevesUrl = (owner: string, ...parts: string[]) =>
  [`${API_BASE}/sleeves/${encodeURIComponent(owner)}`, ...parts.map(encodeURIComponent)].join("/");

/** The core and other sleeves, ticker tags and the owner's holdings (#9813). */
export const getSleeves = (owner: string) => fetchJson<SleeveList>(sleevesUrl(owner));

/** Add a sleeve from a name, size and either a strategy id or targets. */
export const createSleeve = (owner: string, sleeve: SleeveInput) =>
  fetchJson<Sleeve>(sleevesUrl(owner), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sleeve),
  });

/** Rename, resize or retarget a sleeve; the core answers 403. */
export const updateSleeve = (owner: string, id: string, sleeve: SleeveInput) =>
  fetchJson<Sleeve>(sleevesUrl(owner, id), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sleeve),
  });

/** Remove a sleeve; its holdings go back to the core. */
export const deleteSleeve = (owner: string, id: string) =>
  fetchJson<{ status: string; id: string }>(sleevesUrl(owner, id), { method: "DELETE" });

/** Copy a strategy's targets into a (non-core) sleeve. */
export const applyStrategyToSleeve = (owner: string, sleeveId: string, strategyId: string) =>
  fetchJson<Sleeve>(sleevesUrl(owner, sleeveId, "apply", strategyId), { method: "POST" });

/** Tag a ticker into a sleeve; the core id (or null) removes the tag. */
export const assignSleeve = (owner: string, ticker: string, sleeveId: string | null) =>
  fetchJson<SleeveList>(sleevesUrl(owner, "assignments", ticker), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sleeve_id: sleeveId }),
  });

/** The owner's investment plan record; rejects with `status` 404 when none is saved. */
export const getInvestmentPlan = (owner: string) =>
  fetchJson<InvestmentPlanResponse>(`${API_BASE}/plans/${encodeURIComponent(owner)}`);

/** The read-only cash deployment bot run: each schedule's progress and any tranche due now (#10480). */
export const getCashDeployment = (owner: string) =>
  fetchJson<CashDeploymentRun>(`${API_BASE}/cash-deployment/${encodeURIComponent(owner)}`);

/** The read-only cash-drag report: idle cash against cited, wrapper-eligible rates (#11671). */
export const getCashDrag = (owner: string, access: CashDragAccess) =>
  fetchJson<CashDragReport>(`${API_BASE}/cash-drag/${encodeURIComponent(owner)}?access=${access}`);

/** Save the cash an account holds on purpose; zero removes it. The only thing the report writes. */
export const setCashDragReserve = (owner: string, account: string, amountGbp: number) =>
  fetchJson<{ account: string; amount_gbp: number }>(
    `${API_BASE}/cash-drag/${encodeURIComponent(owner)}/reserves/${encodeURIComponent(account)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount_gbp: amountGbp }),
    },
  );

const cashScheduleUrl = (owner: string, id?: string) =>
  `${API_BASE}/cash-deployment/${encodeURIComponent(owner)}/schedules${id ? `/${encodeURIComponent(id)}` : ""}`;

/** Save the owner's own phasing schedule; the app never proposes one. */
export const createCashDeploymentSchedule = (owner: string, body: CashDeploymentScheduleInput) =>
  fetchJson<CashDeploymentSchedule>(cashScheduleUrl(owner), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export const updateCashDeploymentSchedule = (owner: string, id: string, body: CashDeploymentScheduleInput) =>
  fetchJson<CashDeploymentSchedule>(cashScheduleUrl(owner, id), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export const deleteCashDeploymentSchedule = (owner: string, id: string) =>
  fetchJson<{ deleted: string }>(cashScheduleUrl(owner, id), { method: "DELETE" });

/** Validate and save the owner's investment plan record. */
export const saveInvestmentPlan = (owner: string, plan: Partial<InvestmentPlan>) =>
  fetchJson<InvestmentPlanResponse>(`${API_BASE}/plans/${encodeURIComponent(owner)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(plan),
  });

const journalUrl = (owner: string, path = "") =>
  `${API_BASE}/decision-journal/${encodeURIComponent(owner)}${path}`;

/** The owner's decision journal (#10481): entries with reviews, and unlogged qualifying trades. */
export const getDecisionJournal = (owner: string) =>
  fetchJson<DecisionJournalResponse>(journalUrl(owner));

/** A pre-filled draft for a trade (`source_ref`) or a plan target change. Nothing is saved. */
export const createDecisionDraft = (
  owner: string,
  body: { source_ref: string } | { previous_target: Record<string, number>; target: Record<string, number> }
) => fetchJson<DecisionDraft>(journalUrl(owner, "/drafts"), jsonInit("POST", body));

/** Log a decision the owner has completed and confirmed; appends it to the plan. */
export const confirmDecision = (
  owner: string,
  draft: DecisionDraft & { expectation?: DecisionExpectation }
) =>
  fetchJson<DecisionJournalEntry>(
    journalUrl(owner, "/entries"),
    jsonInit("POST", { ...draft, confirmed: true })
  );

/** Stop listing a trade as unlogged. */
export const dismissDecisionChange = (owner: string, sourceRef: string) =>
  fetchJson<{ dismissed: string }>(
    journalUrl(owner, "/dismissed"),
    jsonInit("POST", { source_ref: sourceRef })
  );

/** Save the owner's lesson on a review. */
export const saveDecisionLesson = (owner: string, entryId: string, horizonMonths: number, lesson: string) =>
  fetchJson<{ lesson: string | null }>(
    journalUrl(owner, `/entries/${encodeURIComponent(entryId)}/reviews/${horizonMonths}/lesson`),
    jsonInit("PUT", { lesson })
  );

/** Run the daily journal pass now for one owner: list unlogged trades and run due reviews. */
export const runDecisionJournal = (owner: string) =>
  fetchJson<{ unlogged: UnloggedChange[]; reviews_run: { entry_id: string; horizon_months: number }[] }>(
    journalUrl(owner, "/run"),
    { method: "POST" }
  );

const planBriefUrl = (owner: string, ...parts: string[]) =>
  [`${API_BASE}/plan-brief/${encodeURIComponent(owner)}`, ...parts.map(encodeURIComponent)].join("/");

/** The owner's latest plan-drift brief (#10475); rejects with `status` 404 when none is saved. */
export const getLatestPlanBrief = (owner: string) =>
  fetchJson<PlanBrief>(planBriefUrl(owner, "latest"));

/** Saved plan-drift briefs, newest first, as summaries. */
export const listPlanBriefs = (owner: string) =>
  fetchJson<{ owner: string; briefs: PlanBriefSummary[] }>(planBriefUrl(owner));

/** One saved plan-drift brief in full. */
export const getPlanBrief = (owner: string, id: string) =>
  fetchJson<PlanBrief>(planBriefUrl(owner, id));

/** Generate, save and return a new plan-drift brief now. */
export const runPlanBrief = (owner: string) =>
  fetchJson<PlanBrief>(planBriefUrl(owner, "run"), { method: "POST" });

/** Fetch per-ticker VaR contribution breakdown for an owner. */
export const getVarBreakdown = (
  owner: string,
  opts: { days?: number; confidence?: number; horizonDays?: number } = {},
): Promise<VarBreakdownResponse> => {
  const params = new URLSearchParams();
  if (opts.days != null) params.set("days", String(opts.days));
  if (opts.confidence != null)
    params.set("confidence", String(opts.confidence));
  if (opts.horizonDays != null)
    params.set("horizon_days", String(opts.horizonDays));
  const qs = params.toString();
  return fetchJson<{
    breakdown?: VarBreakdown[];
    scenarios?: VarScenario[];
    var_date?: string | null;
    var_loss_percent?: number | null;
  } | VarBreakdown[]>(
    `${API_BASE}/var/${owner}/breakdown${qs ? `?${qs}` : ""}`
  ).then((response) => (
    Array.isArray(response)
      ? { breakdown: response, scenarios: [], varDate: null, varLossPercent: null }
      : {
          breakdown: response.breakdown ?? [],
          scenarios: response.scenarios ?? [],
          varDate: response.var_date ?? null,
          varLossPercent: response.var_loss_percent ?? null,
        }
  ));
};

/** Fetch timeseries data quality metrics (gaps, duplicates, outliers) per cached position. */
export const getDataQualityTimeseries = async (
  opts: {
    ticker?: string;
    exchange?: string;
    gapThresholdDays?: number;
    outlierSigma?: number;
    rollingWindow?: number;
  } = {},
): Promise<DataQualityTimeseriesResponse> => {
  const params = new URLSearchParams();
  if (opts.ticker) params.set("ticker", opts.ticker);
  if (opts.exchange) params.set("exchange", opts.exchange);
  if (opts.gapThresholdDays != null)
    params.set("gap_threshold_days", String(opts.gapThresholdDays));
  if (opts.outlierSigma != null)
    params.set("outlier_sigma", String(opts.outlierSigma));
  if (opts.rollingWindow != null)
    params.set("rolling_window", String(opts.rollingWindow));
  const qs = params.toString();
  return dataQualityTimeseriesContractSchema.parse(
    await fetchJson<DataQualityTimeseriesResponse>(
      `${API_BASE}/data-quality/timeseries${qs ? `?${qs}` : ""}`,
    ),
  );
};

// ───────────── Data Quality Admin API (read-write) ─────────────

export interface DataQualityIssue {
  id: string;
  type: string;
  severity: "high" | "medium" | "low";
  entity: Record<string, unknown>;
  description: string;
  suggested_fix: string;
  preview: Record<string, unknown>;
  fixable: boolean;
}

export interface DataQualityIssuesResponse {
  count: number;
  issues: DataQualityIssue[];
}

export interface DataQualityAuditEntry {
  id: string;
  timestamp: string;
  action: string;
  issue_id: string;
  entity: Record<string, unknown>;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  actor: string | null;
}

export interface DataQualityAuditResponse {
  count: number;
  entries: DataQualityAuditEntry[];
}

export interface DataQualityFixResult {
  status: string;
  ticker?: string;
  rows?: number;
  removed?: number;
  audit_id?: string;
}

export interface DataQualityBatchFixResponse {
  applied: number;
  failed: number;
  results: Array<{ issue_id: string; status: string; detail?: string } & DataQualityFixResult>;
}

export const getDataQualityIssues = async (filters: {
  type?: string;
  severity?: string;
  owner?: string;
  account?: string;
  ticker?: string;
} = {}): Promise<DataQualityIssuesResponse> => {
  const params = new URLSearchParams();
  if (filters.type) params.set("type", filters.type);
  if (filters.severity) params.set("severity", filters.severity);
  if (filters.owner) params.set("owner", filters.owner);
  if (filters.account) params.set("account", filters.account);
  if (filters.ticker) params.set("ticker", filters.ticker);
  const qs = params.toString();
  return dataQualityIssuesContractSchema.parse(
    await fetchJson<DataQualityIssuesResponse>(
      `${API_BASE}/data-quality/issues${qs ? `?${qs}` : ""}`,
      {},
      ADMIN_SCAN_TIMEOUT_MS,
    ),
  );
};

/** Data Quality's issue list; partial (series checks so far) while the backend's startup warm-up runs. */
export const getDataQualityIssuesScan = async (): Promise<AdminScan<DataQualityIssuesResponse>> => {
  const { data, warming } = await fetchAdminScan<DataQualityIssuesResponse>("/data-quality/issues");
  return { data: dataQualityIssuesContractSchema.parse(data), warming };
};

export const getDataQualityIssuePreview = async (
  issueId: string,
): Promise<DataQualityIssue> => {
  return fetchJson<DataQualityIssue>(
    `${API_BASE}/data-quality/issues/${encodeURIComponent(issueId)}/preview`,
  );
};

export const fixDataQualityIssue = async (
  issueId: string,
): Promise<DataQualityFixResult> => {
  return fetchJson<DataQualityFixResult>(
    `${API_BASE}/data-quality/issues/${encodeURIComponent(issueId)}/fix`,
    { method: "POST" },
  );
};

export const fixDataQualityBatch = async (
  issueIds: string[],
): Promise<DataQualityBatchFixResponse> => {
  return fetchJson<DataQualityBatchFixResponse>(`${API_BASE}/data-quality/fixes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ issue_ids: issueIds }),
  });
};

export const dedupeDataQualitySeries = async (
  ticker: string,
  exchange: string,
): Promise<DataQualityFixResult> => {
  return fetchJson<DataQualityFixResult>(
    `${API_BASE}/data-quality/series/${encodeURIComponent(ticker)}/${encodeURIComponent(exchange)}/dedupe`,
    { method: "POST" },
  );
};

export type DataStewardVerdict = "fix_available" | "needs_human" | "not_a_problem" | "error";

export interface DataStewardEvidence {
  tool: string;
  arguments: Record<string, unknown>;
  result: string;
  truncated: boolean;
  is_error: boolean;
}

export interface DataStewardItem {
  issue_id: string;
  issue_type: string;
  severity: string;
  entity: Record<string, unknown>;
  description: string;
  fixable: boolean;
  verdict: DataStewardVerdict;
  root_cause?: string;
  summary?: string;
  checked?: string[];
  unclear?: string[];
  confidence?: number | null;
  exposure_gbp: number | null;
  exposure_pct: number | null;
  evidence: DataStewardEvidence[];
  proposed_fix?: { method: string; path: string; issue_id: string; description?: string | null };
  allowlist_reason?: string;
  error?: string;
}

/** One data steward run (#10471): triaged data-quality issues with their evidence. */
export interface DataStewardReport {
  run_id: string;
  started_at: string;
  finished_at: string | null;
  status: "ok" | "partial" | "error" | "running";
  provider: string;
  model: string;
  totals: { input_tokens: number; output_tokens: number; tool_calls: number; cost_usd: number | null };
  portfolio_value_gbp: number | null;
  issues_found: number;
  issues_held: number;
  issues_investigated: number;
  skipped_unheld: number;
  skipped_over_limit: number;
  errors: Array<{ stage: string; error: string }>;
  items: DataStewardItem[];
}

/** The latest saved steward report, or null when there has been no run yet. */
export const getDataStewardLatest = async (): Promise<DataStewardReport | null> => {
  try {
    return await fetchJson<DataStewardReport>(`${API_BASE}/data-steward/latest`);
  } catch (e) {
    if ((e as { status?: number }).status === 404) return null;
    throw e;
  }
};

export const getDataQualityAudit = async (
  limit?: number,
): Promise<DataQualityAuditResponse> => {
  const qs = limit != null ? `?limit=${limit}` : "";
  return dataQualityAuditContractSchema.parse(
    await fetchJson<DataQualityAuditResponse>(
      `${API_BASE}/data-quality/audit${qs}`,
    ),
  );
};

export const undoDataQualityAudit = async (
  entryId: string,
): Promise<{ status: string; entry_id: string }> => {
  return fetchJson<{ status: string; entry_id: string }>(
    `${API_BASE}/data-quality/audit/${encodeURIComponent(entryId)}/undo`,
    { method: "POST" },
  );
};

// ───────────── AWS Costs Admin ─────────────

export interface AwsCostService {
  service: string;
  amount: number;
  unit: string;
}

export interface AwsCostsResponse {
  start: string;
  end: string;
  total: { amount: number; unit: string };
  services: AwsCostService[];
}

/** GET /admin/aws-costs: AWS spend for [start, end) grouped by service, plus a total. */
export const getAwsCosts = async (opts: { start?: string; end?: string } = {}): Promise<AwsCostsResponse> => {
  const params = new URLSearchParams();
  if (opts.start) params.set("start", opts.start);
  if (opts.end) params.set("end", opts.end);
  const qs = params.toString();
  return awsCostsContractSchema.parse(
    await fetchJson<AwsCostsResponse>(`${API_BASE}/admin/aws-costs${qs ? `?${qs}` : ""}`),
  );
};

// ───────────── Goals API ─────────────
export interface Goal {
  name: string;
  target_amount: number;
  target_date: string;
}

export const getGoals = () => fetchJson<Goal[]>(`${API_BASE}/goals`);

export const createGoal = (goal: Goal) =>
  fetchJson<Goal>(`${API_BASE}/goals`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(goal),
  });

/** Goal detail; without ``current`` the backend uses the latest recorded amount. */
export const getGoal = (name: string, current?: number) =>
  fetchJson<GoalDetail>(
    `${API_BASE}/goals/${encodeURIComponent(name)}${
      current === undefined ? "" : `?current_amount=${current}`
    }`,
  );

/** Record today's amount saved toward a goal; returns the updated detail. */
export const recordGoalProgress = (name: string, amount: number) =>
  fetchJson<GoalDetail>(`${API_BASE}/goals/${encodeURIComponent(name)}/progress`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ amount }),
  });

export const updateGoal = (name: string, goal: Goal) =>
  fetchJson<Goal>(`${API_BASE}/goals/${encodeURIComponent(name)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(goal),
  });

export const deleteGoal = (name: string) =>
  fetchJson<{ status: string }>(`${API_BASE}/goals/${encodeURIComponent(name)}`, {
    method: "DELETE",
  });

// ───────────── Tax API ─────────────
export const harvestTax = (
  positions: { ticker: string; basis: number; price: number }[],
  threshold = 0,
) =>
  fetchJson<{ trades: any[] }>(`${API_BASE}/tax/harvest`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ positions, threshold }),
  });

// ───────────── Allowance Tracker ─────────────
export const getAllowances = (owner?: string) => {
  const suffix = owner ? `?owner=${encodeURIComponent(owner)}` : "";
  return fetchJson<{
    owner: string;
    tax_year: string;
    /** ISO date of the last day of the tax year, and whole days left (#11872). */
    tax_year_end?: string;
    days_left?: number;
    /** Saved pension plan (schedule, else Pension Forecast) against recorded use; null when neither is saved. */
    planned_pension?:
      | {
          /** "forecast" = the monthly contribution saved on Pension Forecast (#11888). */
          source: "schedule" | "forecast";
          planned_to_date_gbp: number;
          planned_tax_year_gbp: number;
          recorded_gbp: number | null;
          carry_forward: "not_checked";
          unreadable?: undefined;
        }
      | { unreadable: true }
      | null;
    /** Each with the ledger rows it counted, when the engine lists them (#12098). */
    allowances: AllowanceMap;
  }>(`${API_BASE}/tax/allowances${suffix}`);
};

// ───────────── Allowance Guardian (#10479) ─────────────
// Money is pence (`*_minor`) throughout.
export type GuardianStatus = "on_time" | "late" | "wrong_amount" | "missing" | "awaiting";

export interface GuardianContributionResult {
  account: string;
  source: string;
  label: string | null;
  expected_date: string;
  expected_amount_minor: number;
  status: GuardianStatus;
  received_amount_minor: number | null;
  difference_minor: number | null;
  days_late: number | null;
}

export interface GuardianWhen {
  date: string;
  month: string;
}

export type GuardianUnavailable = { available: false; reason: string };

export interface GuardianPensionAllowance {
  available: true;
  tax_year: string;
  annual_allowance_minor: number;
  used_to_date_minor: number;
  current_year_remaining_minor: number;
  carry_forward_available_minor: number;
  carry_forward_by_year: { tax_year: string; unused_minor: number; projected_unused_minor: number }[];
  scheduled_remaining_minor: number;
  projected_total_minor: number;
  carry_forward_first_needed: GuardianWhen | null;
  projected_breach: GuardianWhen | null;
  projected_excess_minor: number;
}

export interface GuardianIsaAllowance {
  available: true;
  limit_minor: number;
  subscribed_minor: number;
  scheduled_remaining_minor: number;
  projected_total_minor: number;
  deadline: string;
  days_to_deadline: number;
}

export interface AllowanceGuardianReport {
  owner: string;
  as_of: string;
  tax_year: string;
  schedule_count: number;
  contributions: { results: GuardianContributionResult[]; counts: Record<GuardianStatus, number> };
  pension_allowance: GuardianPensionAllowance | GuardianUnavailable;
  isa_allowance: GuardianIsaAllowance | GuardianUnavailable;
  alerts: { level: "info" | "warning" | "critical"; code: string; message: string }[];
  not_modelled: string[];
  assumptions: string[];
  adviser_note: string;
}

export const getAllowanceGuardian = (owner: string) =>
  fetchJson<AllowanceGuardianReport>(`${API_BASE}/allowance-guardian/${encodeURIComponent(owner)}`);

// Mirrors backend/allowance_guardian/schedule.py (#10496).
export type ContributionFrequency = "monthly" | "quarterly" | "annual";
export type ContributionSource =
  | "personal_relief_at_source"
  | "personal_gross"
  | "employer"
  | "isa_subscription";

export interface ScheduledContribution {
  account: string;
  /** Pence paid in (net of relief at source). */
  amount_minor: number;
  frequency: ContributionFrequency;
  source: ContributionSource;
  expected_day: number;
  start_date: string;
  end_date?: string | null;
  label?: string | null;
}

export interface ContributionSchedule {
  owner: string;
  contributions: ScheduledContribution[];
}

const scheduleUrl = (owner: string) =>
  `${API_BASE}/allowance-guardian/${encodeURIComponent(owner)}/schedule`;

export const getContributionSchedule = (owner: string) =>
  fetchJson<ContributionSchedule>(scheduleUrl(owner));

/** Replace the owner's schedule; a 400 rejects with the backend's validation detail as the message. */
export const putContributionSchedule = (owner: string, schedule: ContributionSchedule) =>
  fetchJson<ContributionSchedule>(scheduleUrl(owner), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(schedule),
  });

// ───────────── Pension Forecast ─────────────
export interface PensionIncomeBreakdown {
  state_pension_annual?: number | null;
  defined_benefit_annual?: number | null;
  defined_contribution_annual?: number | null;
}

export interface PensionForecastYear {
  age: number;
  /** State Pension and defined benefit income in payment that year. */
  income: number;
  /** Defined benefit income in payment that year. */
  defined_benefit_income?: number;
  /** State Pension in payment that year, pro-rated in its start year. */
  state_pension_income?: number;
  /** What the pot itself pays that year, once it can be drawn. */
  pot_income?: number;
  /** `income` plus `pot_income`. */
  total_income?: number;
}

export interface PensionForecastResponse {
  forecast: PensionForecastYear[];
  /** In today's money when `inflation_pct` is above zero. */
  projected_pot_gbp: number;
  projected_pot_nominal_gbp?: number;
  /**
   * Year-end pot for each working year, in the same basis as
   * `projected_pot_gbp`, ending on it. Absent from older responses.
   */
  pot_path?: Array<{ year: number; pot_gbp: number }>;
  inflation_pct?: number;
  /** Prices every money figure is in: "today" (today's money) or "nominal". */
  price_basis?: 'today' | 'nominal';
  investment_growth_pct?: number;
  pension_pot_gbp: number;
  /** The accounts added into `pension_pot_gbp` (#12098). Absent from older responses. */
  pension_pot_accounts?: AccountInput[];
  current_age: number;
  retirement_age: number;
  dob: string;
  state_pension_age?: number | null;
  /** The legislated start date, which lands mid-year for transitional ages. */
  state_pension_date?: string | null;
  /** The age the pot can normally be drawn from: 55, or 57 from 6 April 2028. */
  pension_access_age?: number | null;
  pension_access_date?: string | null;
  earliest_retirement_age: number | null;
  retirement_income_breakdown?: PensionIncomeBreakdown | null;
  retirement_income_total_annual?: number | null;
  state_pension_annual?: number | null;
  contribution_annual?: number | null;
  desired_income_annual?: number | null;
  annuity_multiple_used?: number | null;
  /** Pension metadata files in the owner's folder that the forecast does not read. */
  unread_pension_records?: string[];
}

export interface PensionProfileResponse {
  dob: string;
  current_age: number;
  state_pension_age: number;
  /** The age the pot can normally be drawn from. */
  pension_access_age?: number | null;
}

export const getPensionProfile = (owner: string) =>
  fetchJson<PensionProfileResponse>(
    `${API_BASE}/pension/profile?${new URLSearchParams({ owner }).toString()}`,
  );

/** Record an owner's date of birth (ISO date); returns the age facts it gives (#12078). */
export const putPensionProfile = (owner: string, dob: string) =>
  fetchJson<PensionProfileResponse>(
    `${API_BASE}/pension/profile?${new URLSearchParams({ owner }).toString()}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dob }),
    },
  );

/** A defined benefit pension, as its latest statement gives it. */
export interface PensionDbScheme {
  name: string;
  annual_income_gbp: number;
  normal_retirement_age: number;
  /**
   * Share (%) of the yearly pension paid to a surviving partner once this
   * person's plan ends; absent pays nothing on (#12097).
   */
  survivor_pct?: number;
}

/** One line of the current budget. */
export interface PensionExpenseItem {
  label: string;
  amount: number;
  frequency: "monthly" | "yearly";
  /** The line only counts from this year; absent means it always has. */
  start_year?: number | null;
  /** The line stops once this year has passed; absent means it never ends. */
  end_year?: number | null;
}

/**
 * Income other than pensions and salary. `earnings` pay National Insurance
 * below State Pension age, `taxable` income (such as rent) pays income tax
 * only and `tax_free` pays neither.
 */
export interface PensionOtherIncome {
  label: string;
  /** Pounds a year before tax, in today's money. */
  amount: number;
  type: "earnings" | "taxable" | "tax_free";
  /** The line only counts from this year; absent means from now. */
  start_year?: number | null;
  /** The line stops once this year has passed; absent means the plan's end. */
  end_year?: number | null;
  /** Earnings only: paid into the pot each year after retirement. */
  contribution_annual?: number | null;
  employer_contribution_annual?: number | null;
}

/** Money expected in a given year, such as an inheritance. */
export interface PensionLumpSum {
  year: number;
  amount: number;
  label: string;
}

/** An annuity bought from the pension pot, from the person's own quote. */
export interface PensionAnnuity {
  price_gbp: number;
  /** Paid a year for that price, before any increase. */
  annual_income_gbp: number;
  /** The age it is bought and starts to pay. */
  start_age: number;
  increase: "none" | "fixed" | "inflation";
  /** Yearly increase when `increase` is "fixed". */
  increase_pct?: number;
  /** Tax-free cash to take at purchase; absent takes what the price brings. */
  tax_free_cash_gbp?: number;
  /**
   * Share (%) of each payment that goes on to a surviving partner (a
   * joint-life annuity); absent is a single-life annuity that stops (#12097).
   */
  joint_life_pct?: number;
}

/** Forecast form inputs the owner has changed; absent keys use the page defaults. */
/** How the household takes its pension; see `utils/drawdown.ts`. */
export interface PensionDrawdownSettings {
  tax_free_cash?: "with_withdrawals" | "staged";
  /** Yearly instalments of tax-free cash when it is staged; 1 is a lump sum. */
  tax_free_years?: number;
  order?: "savings_first" | "allowance_first" | "basic_rate_first";
  /** Taxable income per person that `basic_rate_first` draws up to. */
  basic_rate_limit?: number;
  band_surplus?: "needed" | "save";
  personal_allowance?: number;
  lump_sum_allowance?: number;
}

export interface PensionForecastSettings {
  death_age?: number;
  retirement_age?: number;
  state_pension_annual?: number;
  /** ISO date of the State Pension forecast the figure came from (#12078). */
  state_pension_as_of?: string;
  monthly_savings?: number;
  employer_contribution_monthly?: number;
  /** ISO date the saved contribution started; only used for planned-to-date. */
  contribution_start_date?: string;
  monthly_spending?: number;
  household?: "single" | "couple";
  career_path?: "steady" | "balanced" | "accelerated";
  /**
   * Yearly growth of ISAs and other savings, before inflation; absent holds
   * them flat in today's money.
   */
  savings_growth_pct?: number;
  /** Another owner whose forecast is combined with this one. */
  partner?: string;
  /** Gross pay before tax, received until retirement. */
  current_salary_annual?: number;
  pension_method?: "salary_sacrifice" | "net_pay" | "relief_at_source";
  /** Contributions entered as a share of gross salary rather than an amount. */
  savings_basis?: "amount" | "percent";
  employer_basis?: "amount" | "percent";
  savings_percent?: number;
  employer_percent?: number;
  current_expenses_monthly?: number;
  /** When present, their total replaces `current_expenses_monthly`. */
  expense_items?: PensionExpenseItem[];
  db_pensions?: PensionDbScheme[];
  lump_sums?: PensionLumpSum[];
  other_income?: PensionOtherIncome[];
  drawdown?: PensionDrawdownSettings;
  /** Absent means no annuity. */
  annuity?: PensionAnnuity;
}

const pensionSettingsUrl = (owner: string) =>
  `${API_BASE}/pension/settings?${new URLSearchParams({ owner }).toString()}`;

export const getPensionSettings = (owner: string) =>
  fetchJson<PensionForecastSettings>(pensionSettingsUrl(owner));

export const putPensionSettings = (
  owner: string,
  settings: PensionForecastSettings,
) =>
  fetchJson<PensionForecastSettings>(pensionSettingsUrl(owner), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings),
    // Lets a save started as the page is closed or reloaded still arrive.
    keepalive: true,
  });

/** The owner's own note on their saved plan (#12191). Nothing is scheduled. */
export interface PensionPlanNote {
  text: string;
  /** `YYYY-MM`: when the owner means to look again. */
  look_again?: string | null;
  /** ISO date the note was saved. */
  noted_on: string;
}

type PensionPlanNoteResponse = { note: PensionPlanNote | null };

const pensionPlanNoteUrl = (owner: string) =>
  `${API_BASE}/pension/plan-note?${new URLSearchParams({ owner }).toString()}`;

export const getPensionPlanNote = (owner: string) =>
  fetchJson<PensionPlanNoteResponse>(pensionPlanNoteUrl(owner));

export const putPensionPlanNote = (
  owner: string,
  note: { text: string; look_again?: string },
) =>
  fetchJson<PensionPlanNoteResponse>(pensionPlanNoteUrl(owner), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(note),
  });

export const deletePensionPlanNote = (owner: string) =>
  fetchJson<PensionPlanNoteResponse>(pensionPlanNoteUrl(owner), {
    method: "DELETE",
  });

/** One saved change to the forecast inputs; `null` means the page default. */
export interface PensionPlanChange {
  field: string;
  old: unknown;
  new: unknown;
}

export interface PensionPlanHistory {
  locked: boolean;
  /** Newest first. */
  entries: {
    id: string;
    at: string;
    changes: PensionPlanChange[];
    undone: boolean;
  }[];
}

const pensionHistoryUrl = (path: "history" | "lock" | "undo", owner: string) =>
  `${API_BASE}/pension/settings/${path}?${new URLSearchParams({ owner }).toString()}`;

export const getPensionPlanHistory = (owner: string) =>
  fetchJson<PensionPlanHistory>(pensionHistoryUrl("history", owner));

export const putPensionPlanLock = (owner: string, locked: boolean) =>
  fetchJson<PensionPlanHistory>(pensionHistoryUrl("lock", owner), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ locked }),
  });

/** Put back the values the latest change, `id`, replaced. */
export const undoPensionPlanChange = (owner: string, id: string) =>
  fetchJson<{
    settings: PensionForecastSettings;
    history: PensionPlanHistory;
  }>(pensionHistoryUrl("undo", owner), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });

export const getPensionForecast = ({
  owner,
  deathAge,
  retirementAge,
  statePensionAnnual,
  contributionAnnual,
  contributionMonthly,
  desiredIncomeAnnual,
  investmentGrowthPct,
  dbPensions,
  pensionPotGbp,
}: {
  owner: string;
  deathAge: number;
  retirementAge?: number;
  statePensionAnnual?: number;
  contributionAnnual?: number;
  contributionMonthly?: number;
  desiredIncomeAnnual?: number;
  investmentGrowthPct?: number;
  dbPensions?: PensionDbScheme[];
  /** Project this pot instead of today's holdings (#12079 re-runs a stored plan). */
  pensionPotGbp?: number;
}) => {
  const params = new URLSearchParams({
    owner,
    death_age: String(deathAge),
  });
  if (retirementAge !== undefined) {
    params.set("retirement_age", String(retirementAge));
  }
  if (statePensionAnnual !== undefined) {
    params.set("state_pension_annual", String(statePensionAnnual));
  }
  if (contributionAnnual !== undefined) {
    params.set("contribution_annual", String(contributionAnnual));
  }
  if (contributionMonthly !== undefined) {
    params.set("contribution_monthly", String(contributionMonthly));
  }
  if (desiredIncomeAnnual !== undefined) {
    params.set("desired_income_annual", String(desiredIncomeAnnual));
  }
  if (investmentGrowthPct !== undefined) {
    params.set("investment_growth_pct", String(investmentGrowthPct));
  }
  for (const scheme of dbPensions ?? []) {
    params.append(
      "db_pension",
      `${scheme.annual_income_gbp}:${scheme.normal_retirement_age}`,
    );
  }
  if (pensionPotGbp !== undefined) {
    params.set("pension_pot_gbp", String(pensionPotGbp));
  }
  return fetchJson<PensionForecastResponse>(
    `${API_BASE}/pension/forecast?${params.toString()}`,
  );
};

// ───────────── Stored retirement-plan verdicts (#12079) ─────────────

/** The figures behind a saved plan's verdict, as `savingsOutlook` works them out. */
export interface PlanVerdictFigures {
  /** First year the savings are below zero; null when they last. */
  run_out_year: number | null;
  /** The plan's last year (the year they last to). */
  end_year: number;
  /**
   * Savings plus the pension pots that can be drawn, before any tax, in the
   * year they are lowest together: Pension Forecast's lowest point (#12119).
   */
  lowest_money_gbp: number;
  /** The year of that lowest point. */
  lowest_year: number;
  starting_savings_gbp: number;
  pension_pots_gbp: number;
}

/** The causes the change in the money at the lowest point is split into, in swap order. */
export type PlanVerdictPart = "time" | "ledger" | "markets" | "spending" | "assumptions";

export interface PlanVerdictChangeRecord {
  previous_recorded_at: string;
  change_gbp: number;
  /** Null when the change could not be split. */
  parts_gbp: Record<PlanVerdictPart, number> | null;
}

export interface PlanVerdictSnapshot {
  recorded_at: string;
  as_of: string;
  verdict: PlanVerdictFigures;
  /** What the verdict was worked out from; read back by the next visit only. */
  inputs: unknown;
  change: PlanVerdictChangeRecord | null;
  /**
   * Keys of the plan status gaps on that visit (#12188); null or absent when
   * they were not all checked.
   */
  checks?: string[] | null;
}

/** Money paid into (positive) or out of a person's pots since the baseline. */
export interface PlanVerdictFlows {
  pension_gbp: number;
  savings_gbp: number;
  skipped: number;
}

export interface PlanVerdictBaseline {
  baseline: PlanVerdictSnapshot | null;
  /** Per person in the baseline; null when theirs could not be read. */
  flows: Record<string, PlanVerdictFlows | null>;
}

const planVerdictUrl = (owner: string) =>
  `${API_BASE}/plan-verdict/${encodeURIComponent(owner)}`;

/** The snapshot this visit is compared with, and the ledger since it. */
export const getPlanVerdictBaseline = (owner: string) =>
  fetchJson<PlanVerdictBaseline>(`${planVerdictUrl(owner)}/baseline`);

/** Record this visit's verdict; a reload within the hour replaces it. */
export const recordPlanVerdict = (
  owner: string,
  snapshot: {
    verdict: PlanVerdictFigures;
    inputs: unknown;
    change: PlanVerdictChangeRecord | null;
    checks?: string[];
  },
) =>
  fetchJson<{ stored: boolean; recorded_at: string | null }>(
    planVerdictUrl(owner),
    jsonInit("POST", snapshot),
  );

// ───────────── Retirement readiness (#10484) ─────────────
export interface RetirementWindow {
  start_year: number;
  end_year: number;
  sustainable_income_gbp: number;
}

/** Where a readiness run input came from. */
export type RetirementInputSource =
  | "run"
  | "saved"
  | "previous_run"
  | "default"
  | "schedule"
  | "all_in_cost";

/** What a readiness run simulated. Reports stored before #11566 have no `sources` or `db_pensions`. */
export interface RetirementReadinessInputs {
  pot_gbp: number;
  retirement_age: number;
  death_age: number;
  state_pension_age?: number;
  state_pension_annual?: number;
  contribution_annual?: number;
  investment_growth_pct?: number;
  fee_pct?: number | null;
  db_pensions?: { name: string; annual_income_gbp: number; from_age: number }[];
  sources?: {
    retirement_age?: RetirementInputSource;
    death_age?: RetirementInputSource;
    state_pension_annual?: RetirementInputSource;
    contribution_annual?: RetirementInputSource;
    investment_growth_pct?: RetirementInputSource;
    fee_pct?: RetirementInputSource;
    db_pensions?: RetirementInputSource;
  };
  /** Pension holdings behind a recorded-cost fee, and how many have no fund charge (#12012). */
  fee_coverage?: { holding_count: number; unknown_count: number };
}

export interface RetirementReadinessReport {
  owner: string;
  run_date: string;
  headline: { survival_pct: number; income_gbp: number | null };
  inputs: RetirementReadinessInputs;
  results: {
    projection: {
      projected_pot_nominal_gbp: number;
      start_pot_real_gbp: number;
      years_to_retirement: number;
    };
    simulation: {
      horizon_years: number;
      windows: { count: number; start_years?: number[] };
      sustainable_income: { survival_pct: number; income_gbp: number }[];
      worst: RetirementWindow | null;
      median: RetirementWindow | null;
      best: RetirementWindow | null;
      floor: {
        floor_gbp: number;
        at_income_gbp: number;
        windows_below_floor: number;
        windows_total: number;
      } | null;
    };
    mapping: { proxy_share_pct: number };
    data_notes: string[];
  };
  attribution: {
    previous_run_date: string;
    change_gbp: number;
    parts_gbp: {
      contributions: number;
      markets: number;
      assumptions: number;
      data_revision: number;
    };
  } | null;
  assumption_changes: { label: string; input?: string }[];
  market: { flags: string[] };
  caveats: string[];
  narrative: { text: string; source: "llm" | "template"; note: string | null };
}

export interface RetirementReadinessTrendPoint {
  run_date: string;
  survival_pct: number | null;
  sustainable_income_gbp: number | null;
  pot_gbp: number | null;
}

export const getRetirementReadinessLatest = (owner: string) =>
  fetchJson<RetirementReadinessReport>(
    `${API_BASE}/retirement-readiness/${encodeURIComponent(owner)}/latest`,
  );

export const getRetirementReadinessHistory = (owner: string) =>
  fetchJson<{ owner: string; trend: RetirementReadinessTrendPoint[] }>(
    `${API_BASE}/retirement-readiness/${encodeURIComponent(owner)}/history`,
  );

export const runRetirementReadiness = (owner: string) =>
  fetchJson<RetirementReadinessReport>(
    `${API_BASE}/retirement-readiness/${encodeURIComponent(owner)}/run`,
    { method: "POST" },
  );

// ───────────── Quests API ─────────────
export const getQuests = () =>
  fetchJson<QuestResponse>(`${API_BASE}/quests/today`);

export const completeQuest = (id: string) =>
  fetchJson<QuestResponse>(`${API_BASE}/quests/${encodeURIComponent(id)}/complete`, {
    method: "POST",
  });

// ───────────── Trail tasks API ─────────────
export const getTrailTasks = () =>
  fetchJson<TrailResponse>(`${API_BASE}/trail`);

export const completeTrailTask = (id: string) =>
  fetchJson<TrailResponse>(`${API_BASE}/trail/${encodeURIComponent(id)}/complete`, {
    method: "POST",
  });

// ───────────── Analytics ─────────────
export const logAnalyticsEvent = (payload: AnalyticsEventPayload) =>
  fetchJson<{ status: string }>(`${API_BASE}/analytics/events`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).then(() => undefined);

export const getAnalyticsFunnel = (source: AnalyticsSource) =>
  fetchJson<AnalyticsFunnelSummary>(`${API_BASE}/analytics/funnels/${source}`);

// ───────────── Support tools ─────────────
export interface Finding {
  level: "info" | "warning" | "error";
  message: string;
  suggestion?: string;
}

export const checkPortfolioHealth = () =>
  fetchJson<{ findings: Finding[] }>(
    `${API_BASE}/support/portfolio-health`,
    { method: "POST" },
  );

/** Send free text to the configured Telegram chat (admin only, #11624). */
/** `not_sent` carries a reason code from backend/utils/telegram_utils.py (#11625). */
export interface TelegramSendResult {
  status: "ok" | "not_sent";
  reason?: string;
}

export const sendTelegramMessage = (text: string) =>
  fetchJson<TelegramSendResult>(`${API_BASE}/support/telegram`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });

/** Which AI the server uses and could use: names only, never keys (#12239). */
export interface AiConfig {
  providers: {
    id: string;
    available: boolean;
    models: string[];
    /** Why an unavailable provider is unavailable. */
    reason: string | null;
  }[];
  current: {
    provider: string;
    model: string;
    /** True when picked in the app rather than set by the environment. */
    saved: boolean;
    available: boolean;
  };
  default: { provider: string; model: string };
  /** Features that use the AI. */
  features: string[];
}

export const getAiConfig = () => fetchJson<AiConfig>(`${API_BASE}/config/ai`);

/** Both null goes back to the server's default. */
export const updateAiConfig = (provider: string | null, model: string | null) =>
  fetchJson<AiConfig>(`${API_BASE}/config/ai`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider, model }),
  });

/** Settings an environment variable sets instead of config.yaml (#11625). */
export interface ConfigSources {
  /** Setting key to the variable currently overriding its config.yaml value. */
  overridden: Record<string, string>;
  /** Setting key to the only variable it is ever read from. */
  env_only: Record<string, string>;
}

export const getConfigSources = () =>
  fetchJson<ConfigSources>(`${API_BASE}/config/sources`);

/**
 * Fetch recent backend log output for the Support page's Logs panel.
 *
 * Routed through the authenticated {@link fetchText} path (not a raw
 * `fetch`) so it attaches the Cognito bearer token — otherwise API Gateway's
 * Cognito authorizer rejects the request with 401 before it ever reaches the
 * Lambda on AWS deployments (#6111). `GET /logs` returns `PlainTextResponse`,
 * so this uses fetchText rather than fetchJson.
 */
export const getLogs = () => fetchText(`${API_BASE}/logs`);

// ───────────── Local app self-update ─────────────
// Only registered by the backend when app_env == "local" (a git checkout);
// on AWS the route 404s and the Support page hides the section.
export interface AppUpdateStatus {
  can_update: boolean;
  reason: string | null;
  branch: string | null;
  upstream: string | null;
  current_commit: string | null;
  upstream_commit: string | null;
  behind: number;
  ahead: number;
  dirty: boolean;
  /** True when only a dirty tree blocks the update, so `applyAppUpdate(true)` would work. */
  can_update_with_stash: boolean;
}

export interface AppUpdateResult {
  updated: boolean;
  previous_commit: string;
  current_commit: string;
  changed_files: string[];
  dependencies_changed: string[];
  backend_changed: boolean;
  frontend_changed: boolean;
  stashed: boolean;
  /** False when re-applying the stashed changes conflicted; they stay in the stash. */
  stash_restored: boolean;
  stash_message: string | null;
}

// git fetch/merge can be slower than an ordinary API call on a cold remote.
const APP_UPDATE_TIMEOUT_MS = 120000;

/** `fetch=false` skips `git fetch`, reporting only against the last-fetched upstream. */
export const getAppUpdateStatus = (fetch: boolean) =>
  fetchJson<AppUpdateStatus>(
    `${API_BASE}/support/app-update/status?fetch=${fetch}`,
    {},
    APP_UPDATE_TIMEOUT_MS,
  );

/** `stash=true` stashes uncommitted changes around the fast-forward and re-applies them. */
export const applyAppUpdate = (stash = false) =>
  fetchJson<AppUpdateResult>(
    `${API_BASE}/support/app-update?stash=${stash}`,
    { method: "POST" },
    APP_UPDATE_TIMEOUT_MS,
  );

// ───────────── Data sync with the allotmint-data repo ─────────────
// Owner-only. Each action dispatches a GitHub Actions workflow in the data
// repo; non-owners get 403 and the Support page hides the section.
export interface DataSyncRun {
  status: string | null;
  conclusion: string | null;
  html_url: string | null;
  created_at: string | null;
  actor: string | null;
}

export interface DataSyncStatus {
  configured: boolean;
  repo: string | null;
  pulls_url?: string;
  runs: { pull?: DataSyncRun | null; push?: DataSyncRun | null };
}

export type DataSyncDirection = "pull" | "push";

export const getDataSyncStatus = () =>
  fetchJson<DataSyncStatus>(`${API_BASE}/support/data-sync`);

export const startDataSync = (direction: DataSyncDirection) =>
  fetchJson<{ dispatched: DataSyncDirection; workflow: string; repo: string }>(
    `${API_BASE}/support/data-sync/${direction}`,
    { method: "POST" },
  );

// ───────────── Local MCP server status / restart ─────────────
// Only registered by the backend when app_env == "local"; on AWS the MCP
// server is a Lambda, the route 404s and the Support page hides the panel.
export interface McpServerStatus {
  can_restart: boolean;
  reason: string | null;
  url: string | null;
  port: number | null;
  running: boolean;
  pid: number | null;
  parent_pid: number | null;
  started_at: string | null;
  pro_dir: string | null;
  pro_commit: string | null;
  code_changed: boolean;
  code_changes: string[];
  tool_count: number | null;
  tools_error: string | null;
  log_path: string | null;
}

export interface McpServerRestartResult {
  restarted: boolean;
  reason: string | null;
  stopped_pids: number[];
  pid: number | null;
  tool_count: number | null;
  log_lines: string[];
  log_path: string | null;
}

// Restart waits up to 90s for the new server to answer tools/list.
const MCP_SERVER_RESTART_TIMEOUT_MS = 150000;

export const getMcpServerStatus = () =>
  fetchJson<McpServerStatus>(`${API_BASE}/support/mcp-server/status`);

export const restartMcpServer = () =>
  fetchJson<McpServerRestartResult>(
    `${API_BASE}/support/mcp-server/restart`,
    { method: "POST" },
    MCP_SERVER_RESTART_TIMEOUT_MS,
  );

// ───────────── Account signup ─────────────
export interface AccountSignupRequest {
  name: string;
  email: string;
  note?: string;
}

export interface AccountSignupResponse {
  status: string;
}

/** Submit a public account-creation request for admin approval. */
export const requestAccountSignup = (payload: AccountSignupRequest) =>
  fetchJson<AccountSignupResponse>(`${API_BASE}/signup/request`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

// ───────────── First-run setup (packaged desktop app) ─────────────
export interface SetupStatus {
  packaged: boolean;
  /** True while a packaged install holds no account at all. */
  needs_setup: boolean;
  /** An owner that exists but has no account yet, so setup can resume. */
  owner?: string | null;
  full_name?: string | null;
}

export const getSetupStatus = () =>
  fetchJson<SetupStatus>(`${API_BASE}/setup/status`);

// ───────────── Portfolio accounts ─────────────
export interface AccountCreateRequest {
  owner: string;
  account_type: string;
  currency?: string;
  /** ISA accounts only; lets an owner add another ISA (#11551). */
  isa_kind?: IsaKind;
  display_name?: string;
  /** A provider's name; one not yet listed is added (#11643). */
  provider?: string;
  /** Annual interest rate percent. Omit if the account pays none. */
  interest_rate?: number | null;
  /** Day of the month interest is booked on, 1-28. */
  interest_day?: number | null;
}

export interface AccountCreateResponse {
  status: string;
  owner: string;
  account: string;
  currency: string;
  isa_kind?: IsaKind;
  display_name?: string;
}

/** Create a new, empty portfolio account (e.g. ISA, SIPP) for an owner. */
export const createAccount = (payload: AccountCreateRequest) =>
  fetchJson<AccountCreateResponse>(`${API_BASE}/accounts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

export interface AccountUpdateRequest {
  /** ISA accounts only. Omit to leave the stored kind as it is. */
  isa_kind?: IsaKind;
  /** Omit to leave the stored name as it is; blank removes it. */
  display_name?: string;
  /** Annual interest rate percent (#11617). Omit to keep it; null clears it. */
  interest_rate?: number | null;
  /** Day of the month interest is booked on, 1-28. Omit to keep it; null clears it. */
  interest_day?: number | null;
  /** A provider's name, added if new. Omit to leave it; blank removes it. */
  provider?: string;
  /** GBP, USD or EUR; only an account with no holdings or transactions changes (#11662). */
  currency?: string;
  /** A non-sterling account's cash, in that currency; 0 removes it. */
  cash_balance?: number;
}

export interface AccountUpdateResponse {
  status: string;
  currency?: string;
  owner: string;
  account: string;
  isa_kind?: IsaKind;
  display_name?: string;
  interest_rate?: string;
  interest_day?: string;
}

/** Set or change an existing account's display name, ISA kind and interest settings. */
export const updateAccount = (owner: string, account: string, payload: AccountUpdateRequest) =>
  fetchJson<AccountUpdateResponse>(
    `${API_BASE}/accounts/${encodeURIComponent(owner)}/${encodeURIComponent(account)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );

/**
 * What one interest generation did (#11617). `booked` wrote a row,
 * `already_booked` means the period was booked before, `skipped` explains in
 * `skip_reason` why the period earned nothing (e.g. the statement interest
 * already covers it), and `previewed` is a dry run that wrote nothing.
 */
export interface InterestGenerationResponse {
  status: "booked" | "already_booked" | "skipped" | "previewed";
  owner: string;
  account: string;
  period: string;
  period_start: string;
  period_end: string;
  days: number;
  rate_pct: number;
  balance_minor: number;
  amount_minor: number;
  transaction_id?: string;
  skip_reason?: string;
}

/** Book the interest an account's own rate earns for a period, marked as generated (#11617). */
export const generateAccountInterest = (
  owner: string,
  account: string,
  payload: { date?: string; rate?: number; dry_run?: boolean } = {},
) =>
  fetchJson<InterestGenerationResponse>(
    `${API_BASE}/accounts/${encodeURIComponent(owner)}/${encodeURIComponent(account)}/interest/generate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );

export interface AccountClosureResponse {
  status: "closed" | "reopened";
  owner: string;
  account: string;
  closed_date?: string;
}

const accountClosureUrl = (owner: string, account: string, action: "close" | "reopen") =>
  `${API_BASE}/accounts/${encodeURIComponent(owner)}/${encodeURIComponent(account)}/${action}`;

/**
 * Mark an account closed, keeping its history (#12161). The API refuses with
 * 409 while the account still holds cash or investments.
 */
export const closeAccount = (owner: string, account: string, closedDate: string) =>
  fetchJson<AccountClosureResponse>(accountClosureUrl(owner, account, "close"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ closed_date: closedDate }),
  });

export const reopenAccount = (owner: string, account: string) =>
  fetchJson<AccountClosureResponse>(accountClosureUrl(owner, account, "reopen"), { method: "POST" });

/** Store that the recorded balance matched the provider on `checkedDate` (#12183). */
export const recordBalanceCheck = (owner: string, account: string, checkedDate: string) =>
  fetchJson<{ owner: string; account: string; balance_checked: string }>(
    `${API_BASE}/accounts/${encodeURIComponent(owner)}/${encodeURIComponent(account)}/balance-check`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ checked_date: checkedDate }),
    },
  );

export interface DeleteAccountResponse {
  status: string;
  owner: string;
  account: string;
  transactions_deleted: number;
}

/**
 * Remove an account and its ledger (#11615). The API refuses with 409 while
 * the account still has transactions unless `force` is set, so the caller has
 * to confirm that history is going with it.
 */
export const deleteAccount = (owner: string, account: string, force = false) =>
  fetchJson<DeleteAccountResponse>(
    `${API_BASE}/accounts/${encodeURIComponent(owner)}/${encodeURIComponent(account)}${force ? "?force=true" : ""}`,
    { method: "DELETE" },
  );

// ───────────── Account providers ─────────────
/** The provider list every household user shares (#11643). */
export const getProviders = () =>
  fetchJson<{ providers: Provider[] }>(`${API_BASE}/account-providers`);

/** Add a provider (admin-only). 409 when the name is taken. */
export const createProvider = (payload: { name: string; url?: string }) =>
  fetchJson<Provider>(`${API_BASE}/account-providers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

/** Rename a provider or change its URL (admin-only); a blank `url` removes it. */
export const updateProvider = (id: string, payload: { name?: string; url?: string }) =>
  fetchJson<Provider>(`${API_BASE}/account-providers/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

/** Remove a provider (admin-only). The API refuses with 409 while an account uses it. */
export const deleteProvider = (id: string) =>
  fetchJson<{ status: string; id: string }>(
    `${API_BASE}/account-providers/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );

// ───────────── Property and mortgages ─────────────
/** One owner's percentage of a property, or of liability for a mortgage. */
export interface PropertyShare {
  owner: string;
  percent: number;
}

export interface MortgageRecord {
  id?: string;
  lender: string;
  balance_gbp: number;
  balance_date: string;
  interest_rate_pct: number;
  rate_type: "fixed" | "variable";
  fixed_until?: string;
  term_end_date?: string;
  remaining_months?: number;
  repayment_type: "repayment" | "interest_only";
  monthly_payment_gbp: number;
  overpayment_monthly_gbp: number;
  liable: PropertyShare[];
  /** Dated balances, oldest first; the latest is `balance_gbp` (#11812). Sent back unchanged on save. */
  balances?: { date: string; balance_gbp: number }[];
}

export interface PropertyRecord {
  id?: string;
  name: string;
  value_gbp: number;
  value_date: string;
  purchase_price_gbp?: number;
  purchase_date?: string;
  owners: PropertyShare[];
  mortgages: MortgageRecord[];
  /** Dated values, oldest first; the latest is `value_gbp` (#11812). The server keeps earlier entries on save. */
  valuations?: { date: string; value_gbp: number }[];
}

export interface PropertyList {
  properties: (PropertyRecord & { id: string })[];
  /** False when this deployment cannot save changes (a read-only dataset). */
  writable: boolean;
}

/** The household's recorded property and mortgages (#11786); never part of investment figures. */
export const getProperty = () => fetchJson<PropertyList>(`${API_BASE}/property`);

export const createProperty = (payload: PropertyRecord) =>
  fetchJson<PropertyRecord>(`${API_BASE}/property`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

export const updateProperty = (id: string, payload: PropertyRecord) =>
  fetchJson<PropertyRecord>(`${API_BASE}/property/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

export const deleteProperty = (id: string) =>
  fetchJson<{ status: string; id: string }>(`${API_BASE}/property/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });

/** Record a value on a date; earlier entries are kept, the same date is replaced (#11812). */
export const recordPropertyValuation = (id: string, date: string, valueGbp: number) =>
  fetchJson<PropertyRecord>(`${API_BASE}/property/${encodeURIComponent(id)}/valuations`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ date, value_gbp: valueGbp }),
  });

/** Record a mortgage balance on a date; earlier entries are kept, the same date is replaced (#11812). */
export const recordMortgageBalance = (
  id: string,
  mortgageId: string,
  date: string,
  balanceGbp: number
) =>
  fetchJson<PropertyRecord>(
    `${API_BASE}/property/${encodeURIComponent(id)}/mortgages/${encodeURIComponent(mortgageId)}/balances`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date, balance_gbp: balanceGbp }),
    }
  );

export interface PropertyHistoryPoint {
  date: string;
  value_gbp: number;
  mortgage_gbp: number;
  net_gbp: number;
}

/** Worth over time (house less mortgage) for the owners, a step series from recorded figures (#11812). */
export const getPropertyHistory = (owners: string[]) => {
  const params = new URLSearchParams();
  owners.forEach((owner) => params.append("owner", owner));
  return fetchJson<{ series: PropertyHistoryPoint[] }>(`${API_BASE}/property/history?${params}`);
};

export interface MortgageProjection {
  /** Outstanding balance at each year-end; empty when the owners have no mortgage. */
  series: { year: number; balance_gbp: number }[];
  mortgage_count: number;
  /** Oldest "balance as of" date among the mortgages used. */
  oldest_balance_date: string | null;
  /** Rates as recorded; they are not forecast. */
  rates: { lender: string; rate_pct: number; rate_type: "fixed" | "variable" }[];
}

/** Nominal mortgage balance by year for the owner(s) in view (#11787). */
export const getMortgageProjection = (owners: string[], throughYear?: number) => {
  const params = new URLSearchParams();
  owners.forEach((owner) => params.append("owner", owner));
  if (throughYear !== undefined) params.set("through_year", String(throughYear));
  return fetchJson<MortgageProjection>(`${API_BASE}/property/mortgage-projection?${params}`);
};

export interface PropertySummaryLine {
  id: string | null;
  name: string;
  /** The owners' combined share of the property, as a percentage. */
  ownership_pct: number;
  value_gbp: number;
  value_date: string;
  mortgage_gbp: number;
  mortgage_date: string | null;
  net_gbp: number;
}

export interface PropertySummary {
  properties: PropertySummaryLine[];
  value_gbp: number;
  mortgage_gbp: number;
  net_gbp: number;
  /** The oldest value or balance date among the figures used. */
  oldest_date: string | null;
}

/** House value less mortgage for the owners, each weighted by their share (#11788). */
export const getPropertySummary = (owners: string[]) => {
  const params = new URLSearchParams();
  owners.forEach((owner) => params.append("owner", owner));
  return fetchJson<PropertySummary>(`${API_BASE}/property/summary?${params}`);
};

// ───────────── Household users (owners) ─────────────
export interface OwnerCreateRequest {
  owner: string;
  full_name?: string;
  /** Recorded in `person.json`, which is what admits the identity at login. */
  email?: string;
}

export interface OwnerCreateResponse {
  status: string;
  owner: string;
  full_name?: string;
  email?: string;
}

/** Add a household user (admin-only, #11615). */
export const createOwner = (payload: OwnerCreateRequest) =>
  fetchJson<OwnerCreateResponse>(`${API_BASE}/owners`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

/**
 * Remove a household user (admin-only, #11615). The API refuses with 409 while
 * the owner still holds accounts, so accounts are removed first, deliberately.
 */
export const deleteOwner = (owner: string) =>
  fetchJson<{ status: string; owner: string }>(
    `${API_BASE}/owners/${encodeURIComponent(owner)}`,
    { method: "DELETE" },
  );

// ───────────── Cash transactions ─────────────
/** Cash movement types `POST /transactions` accepts without an instrument. */
export type CashTransactionType = "DEPOSIT" | "WITHDRAWAL" | "INTEREST" | "FEES" | "DIVIDEND";

/** What a cash movement is; the backend's `CASH_KINDS` (#12197). Omit it to leave a row unclassified. */
export type CashKind =
  | "personal_contribution"
  | "tax_relief"
  | "employer_contribution"
  | "transfer_in"
  | "isa_subscription"
  | "isa_transfer_in"
  | "withdrawal"
  | "interest"
  | "fee";

export interface CashTransactionPayload {
  owner: string;
  account: string;
  date: string;
  type: CashTransactionType;
  /** Positive pence; the type gives the direction. */
  amount_minor: number;
  reason: string;
  comments?: string;
  ticker?: string;
  kind?: CashKind;
}

export interface CashTransactionUpdatePayload {
  owner: string;
  account: string;
  amount_minor?: number;
  date?: string;
  reason?: string;
  comments?: string;
  /** Omitting this or ``comments`` clears the stored value. */
  fees?: number;
  /** Sets or changes the row's kind; omitting it keeps the stored one, `null` clears it (#12197). */
  kind?: CashKind | null;
}

/** Record a cash movement (no instrument) against any account (#11615). */
export const createCashTransaction = (payload: CashTransactionPayload) =>
  fetchJson<Transaction>(`${API_BASE}/transactions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

/**
 * Edit a cash row. `type` is deliberately not sent: the API keeps the stored
 * type, and sending one would make it demand the trade fields instead.
 */
export const updateCashTransaction = (id: string, payload: CashTransactionUpdatePayload) =>
  fetchJson<Transaction>(`${API_BASE}/transactions/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

// ───────────── Account transactions CSV (#11641) ─────────────
export type TransactionCsvStatus = "new" | "duplicate" | "error";

export interface TransactionCsvRow {
  line: number;
  status: TransactionCsvStatus;
  message: string | null;
  warning: string | null;
  date: string | null;
  type: string | null;
  ticker: string | null;
  units: number | null;
  price_gbp: number | null;
  amount_minor: number | null;
}

export interface TransactionCsvImportResponse {
  dry_run: boolean;
  counts: Record<TransactionCsvStatus, number>;
  rows: TransactionCsvRow[];
}

const accountTransactionsUrl = (owner: string, account: string) =>
  `${API_BASE}/accounts/${encodeURIComponent(owner)}/${encodeURIComponent(account)}/transactions`;

/** One account's ledger as CSV text, in the format the import reads back. */
export const exportTransactionsCsv = (owner: string, account: string) =>
  fetchText(`${accountTransactionsUrl(owner, account)}.csv`);

/** Preview (`dryRun`) or import a CSV into one account; only new rows are ever written. */
export const importTransactionsCsv = (
  owner: string,
  account: string,
  file: File,
  dryRun: boolean,
): Promise<TransactionCsvImportResponse> => {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("dry_run", String(dryRun));
  return fetchJson<TransactionCsvImportResponse>(`${accountTransactionsUrl(owner, account)}/import-csv`, {
    method: "POST",
    body: formData,
  });
};

// ───────────── Holdings CSV import ─────────────
export interface ImportHoldingsCsvResponse {
  path: string;
}

export interface ReconciledHolding {
  ticker: string;
  units: number;
  value_gbp: number;
}

export interface ReconciledQuantityChange {
  ticker: string;
  stored_units: number;
  imported_units: number;
  delta: number;
}

export interface ReconciledValueChange {
  ticker: string;
  stored_value_gbp: number;
  imported_value_gbp: number;
  delta_gbp: number;
}

export interface ReconcileHoldingsCsvResponse {
  added: ReconciledHolding[];
  removed: ReconciledHolding[];
  quantity_changed: ReconciledQuantityChange[];
  value_changed: ReconciledValueChange[];
  cash_balance: {
    stored_gbp: number;
    imported_gbp: number;
    delta_gbp: number;
  };
}

const createHoldingsCsvFormData = (
  owner: string,
  account: string,
  provider: string,
  file: File,
) => {
  const formData = new FormData();
  formData.append("owner", owner);
  formData.append("account", account);
  formData.append("provider", provider);
  formData.append("file", file);
  return formData;
};

/** Preview how a CSV differs from stored holdings without applying changes. */
export const reconcileHoldingsCsv = (
  owner: string,
  account: string,
  provider: string,
  file: File,
): Promise<ReconcileHoldingsCsvResponse> =>
  fetchJson<ReconcileHoldingsCsvResponse>(`${API_BASE}/holdings/reconcile`, {
    method: "POST",
    body: createHoldingsCsvFormData(owner, account, provider, file),
  });

/**
 * Upload a CSV export of holdings/transactions for `owner`/`account` and have
 * the backend parse it with the given `provider` and persist the result.
 */
export const importHoldingsCsv = (
  owner: string,
  account: string,
  provider: string,
  file: File,
): Promise<ImportHoldingsCsvResponse> =>
  fetchJson<ImportHoldingsCsvResponse>(`${API_BASE}/holdings/import`, {
    method: "POST",
    body: createHoldingsCsvFormData(owner, account, provider, file),
  });

// ───────────── Purchase-price (cost basis) CSV import (#10095) ─────────────
export interface CostBasisImportUpdate {
  owner: string;
  account: string;
  ticker: string;
  units: number;
  cost_basis_gbp: number;
  lots: number;
}

export interface CostBasisImportSkip {
  line: number;
  ticker: string | null;
  account: string | null;
  skip_reason: string;
}

export interface CostBasisImportResponse {
  updated: CostBasisImportUpdate[];
  skipped: CostBasisImportSkip[];
}

/**
 * Upload a CSV of purchase lots (ticker, date, units, unit_cost and optional
 * owner/account columns) to give holdings already on file a recorded cost.
 * `owner` is the default for rows without an owner column.
 */
export const importCostBasisCsv = (
  file: File,
  owner?: string,
): Promise<CostBasisImportResponse> => {
  const formData = new FormData();
  if (owner) formData.append("owner", owner);
  formData.append("file", file);
  return fetchJson<CostBasisImportResponse>(
    `${API_BASE}/holdings/cost-basis/import`,
    { method: "POST", body: formData },
  );
};

/** What POST /holdings/cost-basis/estimate recorded (#10095). */
export interface CostEstimateResponse {
  owner: string;
  account: string;
  ticker: string;
  units: number;
  price_gbp: number;
  cost_basis_gbp: number;
  cost_basis_source: "estimate";
  estimate_date: string;
}

/**
 * "Use current price as cost": record today's price as the *estimated* cost
 * of a holding whose purchase price is lost. Stored and shown as an
 * estimate, never as a recorded purchase price.
 */
export const estimateCostBasis = (
  owner: string,
  account: string,
  ticker: string,
): Promise<CostEstimateResponse> =>
  fetchJson<CostEstimateResponse>(`${API_BASE}/holdings/cost-basis/estimate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ owner, account, ticker }),
  });

// Statement reconciliation (#10474). Amounts are integer pence (`*_minor`).

export type StatementDiffKind =
  | "missing_from_ledger"
  | "missing_from_statement"
  | "amount_mismatch"
  | "fee_mismatch"
  | "cash_mismatch"
  | "units_mismatch";

/** An existing transactions-endpoint call that would apply a suggestion. */
export interface SuggestedTransactionRequest {
  method: "POST" | "PUT";
  path: string;
  body: Record<string, unknown>;
}

export interface StatementDiff {
  kind: StatementDiffKind;
  message: string;
  statement_index: number | null;
  ledger_id: string | null;
  ticker: string | null;
  date: string | null;
  statement_minor: number | null;
  ledger_minor: number | null;
  difference_minor: number | null;
  statement_units: number | null;
  ledger_units: number | null;
  suggestion: { description: string; request: SuggestedTransactionRequest | null };
}

export interface StatementRow {
  index: number;
  date: string;
  type: string;
  description: string | null;
  ticker: string | null;
  isin: string | null;
  units: number | null;
  price_gbp: number | null;
  consideration_minor: number | null;
  fees_minor: number;
  /** Stamp duty included in `fees_minor`, when the statement shows it (#10493). */
  stamp_duty_minor?: number | null;
  amount_minor: number | null;
  flags: string[];
}

export interface StatementReconciliation {
  extracted: {
    document_type: string | null;
    period_start: string | null;
    period_end: string | null;
    opening_cash_minor: number | null;
    closing_cash_minor: number | null;
    rows: StatementRow[];
    warnings: string[];
  };
  matched: Array<{ statement_index: number; ledger_id: string }>;
  diffs: StatementDiff[];
  warnings: string[];
  llm_provider: string;
  sent_to_cloud: boolean;
  explanation: string | null;
}

export interface ReconciliationProvider {
  llm_provider: string;
  sent_to_cloud: boolean;
}

/** Which LLM would read an uploaded statement, so the UI can warn before upload. */
export const getReconciliationProvider = () =>
  fetchJson<ReconciliationProvider>(`${API_BASE}/reconciliation/provider`);

/** Extract a statement and compare it with the ledger. Read-only on the backend. */
export const reconcileStatement = (
  owner: string,
  account: string,
  file: File,
  explainUnmatched = false,
): Promise<StatementReconciliation> => {
  const formData = new FormData();
  formData.append("owner", owner);
  formData.append("account", account);
  formData.append("file", file);
  formData.append("explain_unmatched", explainUnmatched ? "true" : "false");
  // Extraction runs an LLM over the whole document; a local model can take
  // minutes, well past the client-wide default timeout.
  return fetchJson<StatementReconciliation>(
    `${API_BASE}/reconciliation/statement`,
    { method: "POST", body: formData },
    300_000,
  );
};

const SUGGESTION_PATH = /^\/transactions(\/[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:\d+)?$/;

/**
 * Apply one user-accepted suggestion through the existing transactions
 * endpoints: POST /transactions to add a row, PUT /transactions/{id} to edit.
 * Anything else is refused so a suggestion can never reach another endpoint.
 */
export const applyStatementSuggestion = (request: SuggestedTransactionRequest) => {
  const match = SUGGESTION_PATH.exec(request.path);
  const isCreate = request.method === "POST" && match && !match[1];
  const isUpdate = request.method === "PUT" && match && match[1];
  if (!isCreate && !isUpdate) {
    return Promise.reject(new Error(`Unsupported suggestion: ${request.method} ${request.path}`));
  }
  return fetchJson<Transaction>(`${API_BASE}${request.path}`, {
    method: request.method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request.body),
  });
};

// Chat (tool-calling agent over the MCP data-query server)

export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

/** A page the chat may open for the user (see utils/chatPages.ts). */
export type ChatPage = {
  path: string;
  label: string;
  /** One line on what the page shows (#11427); optional for older clients. */
  purpose?: string;
  /** How the page can be scoped, e.g. `owner`, `group`, `ticker`. */
  params?: string[];
};

/** The page the user has open, so "this stock" and "this portfolio" resolve. */
export type ChatContext = {
  path: string;
  ticker?: string;
  /**
   * The owner, or else the group, selected in the app (#10813). Prompt context
   * only: the backend resolves the signed-in user's own owner itself and never
   * uses these for access.
   */
  owner?: string;
  group?: string;
};

/** A file the assistant saved with its export_file tool (#9039). */
export type ChatFile = {
  filename: string;
  media_type: string;
  content_base64: string;
};

export type ChatReply = {
  reply: string;
  /** Set when the assistant asked to open one of the pages sent with the turn. */
  navigate_to?: string | null;
  /** Files (CSV, Excel, Word) the assistant exported during the turn. */
  files?: ChatFile[];
};

// One chat turn can take several LLM round trips plus MCP tool calls; a local
// Ollama model routinely needs 30-90s, well past DEFAULT_FETCH_TIMEOUT_MS.
export const CHAT_FETCH_TIMEOUT_MS = 300000;

/**
 * Send one chat turn to the backend's tool-calling agent (Bedrock, Ollama or
 * DeepSeek). `history` is resent in full each call: POST /chat never reads
 * the saved conversation (see getChatConversation), so the caller owns the
 * running conversation. `pages` are the pages the assistant may open; the
 * reply's `navigate_to` is always one of them.
 */
export const postChat = (
  message: string,
  history: ChatMessage[] = [],
  pages: ChatPage[] = [],
  context?: ChatContext,
): Promise<ChatReply> =>
  fetchJson<ChatReply>(
    `${API_BASE}/chat`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, history, pages, context }),
    },
    CHAT_FETCH_TIMEOUT_MS,
  );

// Saved chat conversation (#8870): one per user, kept on the server so it
// survives the tab and follows the user to other devices. The tree is the
// one utils/chatConversation.ts holds; utils/chatSync.ts does the syncing.

export type SavedChatNode = ChatMessage & { id: string; parentId: string | null };

export type SavedChatTree = {
  nodes: SavedChatNode[];
  active: Record<string, string>;
  nextId: number;
};

export type SavedChatConversation = {
  /** Opaque id of the signed-in user (a hash, never the email). */
  owner: string;
  /** 0 when nothing is saved; a save must name the revision it was based on. */
  revision: number;
  conversation: SavedChatTree;
};

export const getChatConversation = (): Promise<SavedChatConversation> =>
  fetchJson<SavedChatConversation>(`${API_BASE}/chat/conversation`);

/**
 * Replace the saved conversation. Rejects with status 409 when `revision` is
 * no longer current (another tab or device saved first); the error's
 * `body.current` then holds the saved `{ revision, conversation }`.
 */
export const putChatConversation = (
  conversation: SavedChatTree,
  revision: number,
): Promise<{ revision: number }> =>
  fetchJson<{ revision: number }>(`${API_BASE}/chat/conversation`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revision, conversation }),
  });

/** "New chat": archives the saved conversation and starts an empty one. */
export const archiveChatConversation = (): Promise<{ revision: number; archived: boolean }> =>
  fetchJson<{ revision: number; archived: boolean }>(`${API_BASE}/chat/conversation/archive`, {
    method: "POST",
  });

/** Deletes the user's saved chat history: the current conversation and every archived one. */
export const deleteChatHistory = async (): Promise<void> => {
  await fetchText(`${API_BASE}/chat/conversation`, { method: "DELETE" });
};

/** One saved chat in the history list: the current one (`id` "current") or an archived one. */
export type SavedChatSummary = {
  id: string;
  /** The name given to it, or its first question when it has none (`named` false). */
  title: string;
  named: boolean;
  updated_at: string | null;
  messages: number;
};

/** The saved chats, newest first: the current one (unless empty), then the archived ones. */
export const listSavedChats = (): Promise<{ chats: SavedChatSummary[] }> =>
  fetchJson<{ chats: SavedChatSummary[] }>(`${API_BASE}/chat/conversation/history`);

const savedChatUrl = (id: string) => `${API_BASE}/chat/conversation/history/${encodeURIComponent(id)}`;

/** Names a saved chat; an empty title clears the name. */
export const renameSavedChat = async (id: string, title: string): Promise<void> => {
  await fetchText(savedChatUrl(id), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
};

/** Deletes one archived chat. */
export const deleteSavedChat = async (id: string): Promise<void> => {
  await fetchText(savedChatUrl(id), { method: "DELETE" });
};

/** Makes an archived chat the current one; the current one is archived, as by "New chat". */
export const openSavedChat = (
  id: string,
): Promise<{ revision: number; conversation: SavedChatTree; title: string | null }> =>
  fetchJson<{ revision: number; conversation: SavedChatTree; title: string | null }>(`${savedChatUrl(id)}/open`, {
    method: "POST",
  });

/* ------------------------------------------------------------------ */
/* Bots digest (#10485)                                                */
/* ------------------------------------------------------------------ */

export type BotsDigestSeverity = "high" | "medium" | "low" | "info";
export type BotsDigestItemStatus = "new" | "still_open" | "resolved";

export interface BotsDigestEntry {
  id: string;
  bot: string;
  owner: string | null;
  severity: BotsDigestSeverity;
  title: string;
  summary: string;
  link: string | null;
  action_required: boolean;
  created: string;
  dedupe_key: string;
  status: BotsDigestItemStatus;
}

export interface BotsDigestBotStatus {
  bot: string;
  name: string;
  state: "ok" | "failed" | "partial" | "skipped" | "not_run_yet";
  last_run_at: string | null;
  summary: string;
}

export interface BotsDigest {
  owner: string;
  period: "daily" | "weekly" | "monthly";
  generated_at: string;
  opener: string;
  items: BotsDigestEntry[];
  resolved: BotsDigestEntry[];
  bots: BotsDigestBotStatus[];
  truncated: Record<string, number>;
  needs_owner: boolean;
}

const botsDigestUrl = (owner: string, view: "latest" | "history" | "preview") =>
  `${API_BASE}/bots/digest/${encodeURIComponent(owner)}/${view}`;

/** The owner's latest stored bots digest; rejects with `status` 404 when none exists yet. */
export const getBotsDigestLatest = (owner: string) => fetchJson<BotsDigest>(botsDigestUrl(owner, "latest"));

/** Stored bots digests for the owner, newest first. */
export const getBotsDigestHistory = (owner: string, limit = 8) =>
  fetchJson<{ digests: BotsDigest[] }>(`${botsDigestUrl(owner, "history")}?limit=${limit}`);

/** The digest as it would be composed now from the latest bot runs (not saved or sent). */
export const getBotsDigestPreview = (owner: string) => fetchJson<BotsDigest>(botsDigestUrl(owner, "preview"));

/** An owner's digest settings (backend/bots/digest_settings.py:DigestSettings, #10502). */
export interface BotsDigestSettings {
  period: "daily" | "weekly" | "monthly";
  email_enabled: boolean;
  telegram_enabled: boolean;
  include_balances: boolean;
  send_when_empty: boolean;
  per_bot_cap: number;
  /** Bot id -> severities that also alert straight away (default: digest only). */
  alert_immediately_for: Record<string, BotsDigestSeverity[]>;
}

const botsDigestSettingsUrl = (owner: string) => `${API_BASE}/bots/digest/${encodeURIComponent(owner)}/settings`;

/** GET /bots/digest/{owner}/settings: the defaults until any are saved. */
export const getBotsDigestSettings = (owner: string) =>
  fetchJson<BotsDigestSettings>(botsDigestSettingsUrl(owner));

/** PUT /bots/digest/{owner}/settings (owner access): merged over the current ones; 422 on bad values. */
export const updateBotsDigestSettings = (owner: string, settings: Partial<BotsDigestSettings>) =>
  fetchJson<BotsDigestSettings>(botsDigestSettingsUrl(owner), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings),
  });

// ───────────── Bots API (#10477) ─────────────
export type BotKind = "ai" | "rules" | "job";
export type BotRunStatus = "running" | "ok" | "failed" | "partial" | "skipped";

export interface BotRun {
  id: string;
  bot_id: string;
  trigger: "schedule" | "manual" | "invoke" | "event";
  status: BotRunStatus;
  started_at: string;
  finished_at?: string | null;
  duration_seconds?: number | null;
  summary?: string | null;
  report?: Record<string, unknown> | null;
  error?: string | null;
  actor?: string | null;
  owner?: string | null;
  model?: string | null;
  tokens_in?: number | null;
  tokens_out?: number | null;
  cost_usd?: number | null;
  /** Not a recorded run: dated from stored output, so only the date is real. */
  from_stored_output?: boolean;
}

export interface BotSummary {
  id: string;
  name: string;
  description: string;
  kind: BotKind;
  scope: "system" | "owner";
  enabled: boolean;
  cadence: string;
  schedule?: string | null;
  next_run?: string | null;
  /** False when the bot has a schedule this server never fires (#10925). */
  scheduled_here?: boolean;
  /** Scheduled here but no completed run for over twice its period. */
  overdue?: boolean;
  running: boolean;
  last_run?: BotRun | null;
}

/** JSON schema of a bot's settings, as produced by Pydantic. */
export interface BotSettingsSchema {
  properties?: Record<string, BotSettingsSchemaProperty>;
  required?: string[];
}

export interface BotSettingsSchemaProperty {
  type?: string;
  anyOf?: Array<{ type?: string }>;
  enum?: string[];
  title?: string;
  description?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  default?: unknown;
}

export interface BotDetail extends BotSummary {
  settings: Record<string, unknown>;
  settings_schema: BotSettingsSchema;
  can_manage: boolean;
}

export type FeedState =
  | "ok"
  | "stale"
  | "failing"
  | "cooling_down"
  | "disabled"
  | "not_configured"
  | "never_run"
  | "not_tracked"
  | "unknown";

/** One external data feed on the Data sources page (#11621). */
export interface DataFeed {
  id: string;
  name: string;
  supplies: string;
  refreshed_by: string;
  action_path: string | null;
  requires: string | null;
  configured: boolean | null;
  state: FeedState;
  disabled_reason: "offline" | "setting_off" | null;
  last_attempt: string | null;
  last_success: string | null;
  last_failure: string | null;
  last_error: string | null;
  consecutive_failures: number;
  newest_data: string | null;
  cooldown_seconds: number;
  quota_used: number | null;
  quota_limit: number | null;
  last_bot_run: { id: string; status: string; started_at: string } | null;
}

export interface DataSourcesReport {
  generated_at: string;
  offline_mode: boolean;
  feeds: DataFeed[];
}

/** GET /data-sources: every external data feed and its state (admins only). */
export const getDataSources = (): Promise<DataSourcesReport> =>
  fetchJson<DataSourcesReport>(`${API_BASE}/data-sources`);

const botUrl = (id: string) => `${API_BASE}/bots/${encodeURIComponent(id)}`;

/** GET /bots: every bot with its last run and next due time. */
export const getBots = (): Promise<BotSummary[]> => fetchJson<BotSummary[]>(`${API_BASE}/bots`);

/** GET /bots/{id}: one bot with its settings and their JSON schema. */
export const getBot = (id: string): Promise<BotDetail> => fetchJson<BotDetail>(botUrl(id));

/** GET /bots/{id}/runs: run history, newest first. */
export const getBotRuns = (id: string, limit = 20): Promise<BotRun[]> =>
  fetchJson<BotRun[]>(`${botUrl(id)}/runs?limit=${limit}`);

/** GET /bots/{id}/runs/{runId}: one run, for polling Run now. */
export const getBotRun = (id: string, runId: string): Promise<BotRun> =>
  fetchJson<BotRun>(`${botUrl(id)}/runs/${encodeURIComponent(runId)}`);

/** POST /bots/{id}/run (admin): starts a background run; 409 while one is running. */
export const runBotNow = (id: string): Promise<BotRun> =>
  fetchJson<BotRun>(`${botUrl(id)}/run`, { method: "POST" });

/** PUT /bots/{id}/settings (admin): validated (422 on bad values) and audited. */
export const updateBotSettings = (id: string, settings: Record<string, unknown>): Promise<BotDetail> =>
  fetchJson<BotDetail>(`${botUrl(id)}/settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings),
  });

// ───────────── Backup & restore (#12101) ─────────────
export interface BackupNotIncluded {
  what: string;
  reason: string;
}

export interface BackupSummary {
  owners: { owner: string; documents: number }[];
  /** Documents that could not be read, or would not pass a restore's checks. */
  problems: string[];
  not_included: BackupNotIncluded[];
  /** False when this deployment's data is read-only. */
  can_restore: boolean;
}

export type BackupChange =
  | "added"
  | "changed"
  | "removed"
  | "unchanged"
  | "kept_read_only"
  | "kept_not_in_backup";

export interface BackupOwnerPreview {
  owner: string;
  restorable: boolean;
  blocked: "not_allowed" | "needs_admin" | null;
  new_owner: boolean;
  changes: { path: string; change: BackupChange }[];
}

export interface BackupPreview {
  archive_sha256: string;
  created_at: string;
  schema_version: number;
  owners: BackupOwnerPreview[];
  not_included: BackupNotIncluded[];
}

export interface BackupRestoreResult {
  status: "restored";
  owners: {
    owner: string;
    written: string[];
    removed: string[];
    kept_read_only: string[];
    kept_not_in_backup?: string[];
  }[];
}

/** What a backup of the owners the user can see would hold. */
export const getBackupSummary = () => fetchJson<BackupSummary>(`${API_BASE}/data-backup/summary`);

/** The backup zip of every owner the user can see. */
export const downloadBackup = () => fetchBlob(`${API_BASE}/data-backup/export`);

const backupForm = (file: File) => {
  const formData = new FormData();
  formData.append("file", file);
  return formData;
};

/** Check an uploaded backup in full and say what restoring it would change. Writes nothing. */
export const previewBackup = (file: File) =>
  fetchJson<BackupPreview>(`${API_BASE}/data-backup/preview`, { method: "POST", body: backupForm(file) });

/** Restore ``owners`` from the backup that was previewed as ``archiveSha256``. */
export const restoreBackup = (file: File, owners: string[], archiveSha256: string) => {
  const formData = backupForm(file);
  owners.forEach((owner) => formData.append("owners", owner));
  formData.append("archive_sha256", archiveSha256);
  formData.append("confirm", "true");
  return fetchJson<BackupRestoreResult>(`${API_BASE}/data-backup/restore`, { method: "POST", body: formData });
};

export type OwnerSummary = {
  owner: string;
  accounts: string[];
  /** `{account: display_name}` for the accounts that have one (#11551). */
  account_labels?: Record<string, string> | null;
  /** `{account: closed_date}` for closed accounts, which `getOwners` leaves out of `accounts` (#12161). */
  closed_accounts?: Record<string, string> | null;
  full_name?: string | null;
  email?: string | null;
  has_transactions_artifact?: boolean;
  /** Set only for owners under 18, so pages do not open on a child by default. */
  is_child?: boolean;
  /** Set only for the owner marked `primary` in person.json. */
  is_primary?: boolean;
};

export interface Holding {
  ticker: string;
  name: string;
  currency?: string | null;
  units: number;
  acquired_date?: string | null;
  price?: number | null;
  cost_basis_gbp?: number | null;
  cost_basis_currency?: string | null;
  effective_cost_basis_gbp?: number | null;
  effective_cost_basis_currency?: string | null;
  /**
   * How cost_basis/effective_cost_basis_gbp were derived: "book" (a real
   * booked cost), "derived" (a real historical price near a known
   * acquisition date), "unknown" (no booked cost and no acquisition date --
   * cost was set equal to current market value as a last resort and the
   * resulting gain/gain_pct is not a fact, see #7220), "estimate" (the user
   * chose "use current price as cost": the price on cost_basis_estimate_date,
   * not a purchase price, #10095), "cash", or "none".
   */
  cost_basis_source?: string | null;
  /** The day an "estimate" cost was taken from the market price (#10095). */
  cost_basis_estimate_date?: string | null;
  market_value_gbp?: number | null;
  market_value_currency?: string | null;
  gain_gbp?: number | null;
  gain_currency?: string | null;
  gain_pct?: number | null;
  /** Dividends and interest received on this position, GBP (#9038). */
  income_gbp?: number | null;
  /** True when income_gbp is estimated from dividend history, not received cash rows (#10351). */
  income_estimated?: boolean | null;
  /** Gain already realised on units of this position that were sold, GBP. */
  realised_gain_gbp?: number | null;
  /** gain_gbp + realised_gain_gbp + income_gbp; null when any part is unknown. */
  total_return_gbp?: number | null;
  /** total_return_gbp over all cost put into the position, as a percentage. */
  total_return_pct?: number | null;
  /**
   * Trailing 12-month income received over market value, as a percentage
   * (#7019); null when no income was received in that window.
   */
  yield_pct?: number | null;
  /**
   * True when income in that window can't be established (#11513), so a null
   * yield_pct means unknown, not nothing received.
   */
  trailing_income_unknown?: boolean | null;
  current_price_gbp?: number | null;
  current_price_currency?: string | null;
  /** Date of the last known price for this holding */
  last_price_date?: string | null;
  /** Timestamp of the last known price for this holding */
  last_price_time?: string | null;
  /** Whether the current price may be stale */
  is_stale?: boolean | null;
  latest_source?: string | null;
  /**
   * Where the FX rate valuing a non-GBP holding came from (#9664): "live",
   * "cache", "fallback" (an approximate constant) or "missing" (no rate --
   * the holding is left unpriced); null for GBP/GBX holdings, and for a
   * holding with no metadata currency and an unparseable symbol (treated as GBP).
   */
  fx_rate_source?: string | null;
  /**
   * Why the holding has or lacks a GBP price (#10318): "priced", "unconverted"
   * (a close exists but was never converted to GBP) or "no_data"; null for a
   * holding with no units.
   */
  price_status?: string | null;
  day_change_gbp?: number | null;
  day_change_currency?: string | null;
  /** Price change on current units over trailing 7/30/365 days (#10746). */
  change_1w_gbp?: number | null;
  change_1m_gbp?: number | null;
  change_1y_gbp?: number | null;
  change_3y_gbp?: number | null;
  instrument_type?: string | null;
  sector?: string | null;
  /** Where the money is invested; for a fund this can differ from its domicile (#9296). */
  region?: string | null;
  /** Fund domicile / ISIN country region, as stored in instrument metadata (#9296). */
  domicile_region?: string | null;
  /** Annual fund ongoing charge (OCF/TER) in %; null when unknown -- never 0 (#7834). */
  ongoing_charge_pct?: number | null;
  forward_7d_change_pct?: number | null;
  forward_30d_change_pct?: number | null;

  days_held?: number | null;
  sell_eligible?: boolean | null;
  /**
   * Why `sell_eligible` is false (#10812): "hold_period" while the minimum
   * hold is still running, "needs_approval" once it has elapsed but the sale
   * still needs approval. Null when sellable or eligibility is unknown.
   */
  sell_block_reason?: string | null;
  days_until_eligible?: number | null;
  next_eligible_sell_date?: string | null;
}

export type IsaKind = "cash" | "stocks_and_shares";

/** A bank, platform or pension company that holds accounts (#11643). */
export type Provider = {
  id: string;
  name: string;
  url?: string;
};

export type Account = {
  account_type: string;
  display_name?: string | null;
  isa_kind?: IsaKind | string | null;
  /** Annual interest rate percent this account earns, as metadata text (#11617). */
  interest_rate?: string | null;
  /** Day of the month interest is generated on, 1-28 (#11617). */
  interest_day?: string | null;
  /** Id of an entry in `GET /account-providers` (#11643). */
  provider_id?: string | null;
  /** ISO date the account was closed; absent while it is open (#12161). */
  closed_date?: string | null;
  /** ISO date the recorded balance was last confirmed by the owner (#12183). */
  balance_checked?: string | null;
  currency: string;
  last_updated?: string | null;
  value_estimate_gbp: number;
  value_estimate_currency?: string | null;
  holdings: Holding[];
  owner?: string;
};

export type Portfolio = {
  owner: string;
  as_of: string;
  trades_this_month: number;
  trades_remaining: number;
  total_value_estimate_gbp: number;
  total_value_estimate_currency?: string | null;
  accounts: Account[];
};

export type GroupSummary = {
  slug: string;
  name: string;
  members: string[];
};

export type GroupPortfolio = {
  slug: string;
  name: string;
  as_of: string;
  members: string[];
  total_value_estimate_gbp: number;
  total_value_estimate_currency?: string | null;
  trades_this_month?: number;
  trades_remaining?: number;
  accounts: Account[];
  members_summary?: {
    owner: string;
    total_value_estimate_gbp: number;
    total_value_estimate_currency?: string | null;
    trades_this_month: number;
    trades_remaining: number;
  }[];
  subtotals_by_account_type?: Record<string, number>;
};

export type InstrumentSummary = {
  ticker: string;
  name: string;
  grouping?: string | null;
  sector?: string | null;
  exchange?: string | null;
  currency?: string | null;
  units: number;
  market_value_gbp: number;
  market_value_currency?: string | null;
  gain_gbp: number;
  gain_currency?: string | null;
  instrument_type?: string | null;
  gain_pct?: number;
  /** "unknown" when any holding's cost is a guess, so its gain is not a fact (#7785). */
  cost_basis_source?: string | null;

  /* last-price enrichment */
  last_price_gbp?: number | null;
  last_price_currency?: string | null;
  last_price_date?: string | null;
  /** Group portfolio pricing date: the Dashboard's "Pricing as of" date (#11691). */
  pricing_date?: string | null;
  change_7d_pct?: number | null;
  change_30d_pct?: number | null;
  change_90d_pct?: number | null;
  change_180d_pct?: number | null;
  change_1y_pct?: number | null;
};

export interface InstrumentGroupDefinition {
  id: string;
  name: string;
  aliases?: string[] | null;
  category?: string | null;
  category_name?: string | null;
  description?: string | null;
  [key: string]: unknown;
}

export type SectorContribution = {
  sector: string;
  market_value_gbp: number;
  gain_gbp: number;
  cost_gbp: number;
  currency?: string | null;
  gain_pct?: number | null;
  contribution_pct?: number | null;
  /** Share of total market value, in percentage points; null when the total is zero (#7660). */
  weight_pct?: number | null;
  /** Market value of holdings left out of gain/cost (unreliable cost basis, #8488). */
  unknown_cost_market_value_gbp?: number;
};

export type RegionContribution = {
  region: string;
  market_value_gbp: number;
  gain_gbp: number;
  cost_gbp: number;
  currency?: string | null;
  gain_pct?: number | null;
  contribution_pct?: number | null;
  /** Share of total market value, in percentage points; null when the total is zero (#7660). */
  weight_pct?: number | null;
  /** Market value of holdings left out of gain/cost (unreliable cost basis, #8488). */
  unknown_cost_market_value_gbp?: number;
};

/** One country/sector bucket of a look-through breakdown (#9974). */
export type LookThroughBucket = {
  label: string;
  value_gbp: number;
  weight_pct: number;
};

/**
 * One underlying holding of `GET /portfolio-group/{slug}/look-through`
 * (#9974): a security owned directly and/or inside funds, matched by ISIN.
 * `kind` "other" is the unpublished remainder of the funds' holdings.
 */
export type LookThroughHolding = {
  key: string;
  name: string;
  isin: string | null;
  /** Ticker when the position is held directly; links to its details page. */
  ticker?: string | null;
  /** "rest" sums the holdings past the table's row limit; "government_bonds" is one issuing government across bond funds (#11484). */
  kind: "security" | "fund" | "cash" | "other" | "rest" | "government_bonds";
  value_gbp: number;
  weight_pct: number;
  direct_value_gbp: number;
  via_funds_value_gbp: number;
  sources: { ticker: string; value_gbp: number }[];
  /** Only on the "rest" row: how many holdings it sums. */
  count?: number;
  /** Only on the "other in funds" row: its value split by fund, largest first (#11484). */
  other_breakdown?: LookThroughOtherPart[];
};

/** One fund's holdings beyond those it lists, within the "other in funds" row (#11484). */
export type LookThroughOtherPart = {
  ticker: string;
  name: string;
  value_gbp: number;
  weight_pct: number;
  listed_count: number;
  holdings_count: number | null;
  /** Holdings beyond the listed ones; null when the fund's total count is unknown or it is grouped. */
  remaining_count: number | null;
  /** A government bond fund listed by issuer: its remainder is cash or unclassified. */
  grouped?: boolean;
};

export type LookThroughFund = {
  ticker: string;
  name: string;
  value_gbp: number;
  source?: string | null;
  as_of?: string | null;
  holdings_count?: number | null;
};

/** Real exposure by country, sector and holding, looking through funds (#9974). */
export type LookThroughExposure = {
  total_value_gbp: number;
  countries: LookThroughBucket[];
  sectors: LookThroughBucket[];
  holdings: LookThroughHolding[];
  coverage: {
    looked_through_value_gbp: number;
    direct_value_gbp: number;
    not_covered_value_gbp: number;
    cash_value_gbp: number;
    funds: LookThroughFund[];
    not_covered: { ticker: string; name: string; value_gbp: number }[];
  };
};

/**
 * One account's (or the total's) all-in annual cost from `GET /fund-upkeep/.../all-in-cost` (#10482).
 * `fund_charges_gbp` is null when no holding's charge is known; unknown value and
 * trades without fee data are reported separately and never counted as zero cost.
 */
export type AllInCostPart = {
  owner?: string | null;
  account?: string | null;
  value_gbp: number;
  fund_charges_gbp: number | null;
  known_value_gbp: number;
  unknown_value_gbp: number;
  holding_count: number;
  unknown_count: number;
  /** Trade fees not explained by stamp duty or FX (all of `fees` on rows without a breakdown). */
  dealing_fees_gbp: number;
  /** Parts of trade `fees` recorded as stamp duty and FX charges (#10493); optional for older responses. */
  stamp_duty_gbp?: number;
  fx_charges_gbp?: number;
  account_charges_gbp: number;
  trade_count: number;
  trades_without_fee_data: number;
  known_cost_gbp: number;
  known_cost_pct: number | null;
  complete: boolean;
};

export type AllInCost = {
  window: { start: string; end: string };
  accounts: AllInCostPart[];
  total: AllInCostPart;
};

/**
 * An owner's total return from `GET /performance/{owner}/total-return` (#10763): price
 * moves plus dividends and interest, net of deposits. Both null without a transaction ledger.
 */
export type PeriodGainUnavailableReason = "no_ledger" | "missing_members" | "partial_history";

/** Pounds gained over a window, net of money paid in or withdrawn (#11953). */
export type PeriodGainFields = {
  period_gain_gbp?: number | null;
  period_gain_unavailable_reason?: PeriodGainUnavailableReason | null;
  /** First ledger day, when the history is shorter than the window. */
  period_gain_since?: string | null;
};

export type OwnerTotalReturn = PeriodGainFields & {
  /** `total_return_pct` is a fraction despite its name: 0.05 means 5%. */
  owner: string;
  days: number;
  total_return_gbp: number | null;
  total_return_pct: number | null;
};

/** Total return per account of an owner, for accounts with a ledger (#11663). */
export type AccountTotalReturns = {
  owner: string;
  days: number;
  accounts: {
    account_type: string;
    total_return_gbp: number | null;
    total_return_pct: number | null;
  }[];
};

/** A fund data value proposed by the upkeep bot, awaiting the owner's approval (#10482). */
export type FundUpkeepProposal = {
  id: string;
  kind: "ongoing_charge" | "look_through";
  ticker: string;
  isin?: string | null;
  value: unknown;
  source_url: string;
  document_date: string;
  confidence?: string | number | null;
  status: "pending" | "approved" | "rejected" | "undone";
  created_at: string;
  decided_at?: string;
  decided_by?: string | null;
  audit_id?: string;
};

/** A fund's top holding in `GET /instrument/allocation` (#9974). */
export type InstrumentTopHolding = {
  name: string;
  isin: string | null;
  weight_pct: number;
  country?: string | null;
  sector?: string | null;
};

/** One fund an owner holds whose published top holdings include the instrument (#11476). */
export type IndirectExposureFund = {
  owner: string;
  account: string;
  fund_ticker: string;
  fund_name: string;
  /** The fund's top-holding row that matched, as the fund names it. */
  holding_name: string;
  matched_by: "isin" | "name";
  /** The fund's weight in the instrument, % of the fund. */
  weight_pct: number;
  fund_value_gbp: number;
  /** fund_value_gbp x weight_pct / 100. */
  exposure_gbp: number;
  top_holdings_count: number;
  /** How much of the fund its published top holdings cover, %. */
  top_holdings_weight_pct: number;
  holdings_count: number | null;
  as_of: string | null;
  source: string | null;
  source_url: string | null;
};

/** `GET /instrument/indirect-exposure` (#11476): exposure through funds' published top holdings. */
export type InstrumentIndirectExposure = {
  ticker: string;
  direct_value_gbp: number;
  indirect_value_gbp: number;
  total_value_gbp: number;
  funds: IndirectExposureFund[];
};

/** Result of refreshing one fund's look-through data (#9974); `updated` is false when no source covers it. */
export type InstrumentAllocationRefresh = {
  updated: boolean;
  allocation: InstrumentAllocation;
};

/** One instrument's country/sector/holding breakdown for its Research page (#9974). */
export type InstrumentAllocation = {
  ticker: string;
  name: string;
  kind: "fund" | "security" | "fund_uncovered" | "cash";
  source: string | null;
  /** A public page for the fund on its data source, looked up by ISIN. */
  source_url: string | null;
  /** Date the fund's portfolio data refers to. */
  as_of: string | null;
  /** Date the data was last fetched from the source. */
  fetched: string | null;
  /** Caveat recorded with hand-entered data (how it was derived). */
  note?: string | null;
  holdings_count: number | null;
  asset_mix: Record<string, number> | null;
  countries: { label: string; weight_pct: number }[];
  sectors: { label: string; weight_pct: number }[];
  top_holdings: InstrumentTopHolding[];
};

/**
 * One group of `GET /portfolio/{owner}/currencies` or
 * `/portfolio-group/{slug}/currencies` (#9686): exposure by the currency an
 * instrument is *quoted* in (GBX folded into GBP), not its underlying
 * economic exposure. `currency` is the reporting currency.
 */
export type CurrencyContribution = {
  quote_currency: string;
  market_value_gbp: number;
  gain_gbp: number;
  cost_gbp: number;
  currency?: string | null;
  gain_pct?: number | null;
  contribution_pct?: number | null;
  weight_pct?: number | null;
  /** Market value of holdings left out of gain/cost (unreliable cost basis, #8488). */
  unknown_cost_market_value_gbp?: number;
  /** Holdings whose quote currency has no stored GBP rate (#9671 convention). */
  unconverted_holdings?: UnconvertedHolding[];
};

export interface PerformancePoint {
  date: string;
  value: number;
  daily_return?: number | null;
  weekly_return?: number | null;
  /**
   * Ledger total return since the first history day: price moves plus
   * dividends and interest, net of deposits and withdrawals (the basis of
   * the time-weighted return and the reports). Null when unavailable (#10128).
   */
  cumulative_return?: number | null;
  /** The old price-only return of today's holdings, which leaves income out (#10128). */
  price_return?: number | null;
  running_max?: number;
  drawdown?: number | null;
}

export interface DataQualityIssue {
  date: string;
  value: number;
  previousValue: number;
  nextValue: number;
}

export interface PerformanceResponse {
  history: PerformancePoint[];
  time_weighted_return?: number | null;
  xirr?: number | null;
  /**
   * Why ``xirr`` is null (#7214): "insufficient_cash_flows" or "no_solution"
   * from the backend, or "load_failed" when the group XIRR request failed.
   */
  xirrUnavailableReason?: string | null;
  reportingDate?: string | null;
  previousDate?: string | null;
  dataQualityIssues?: DataQualityIssue[];
  /**
   * Group scope only (#7228): true when at least one member's transaction
   * ledger was missing, so time_weighted_return/xirr are computed from an
   * incomplete cash-flow picture (their holdings still count toward the
   * combined value series) and should be presented as unreliable rather
   * than an exact figure.
   */
  partial?: boolean;
  missingMembers?: string[];
  /** "ledger_total_return", or "unavailable" when there is no ledger or cash is excluded (#10128). */
  cumulativeReturnBasis?: string | null;
  /** "no_ledger" or "exclude_cash" when cumulativeReturnBasis is "unavailable". */
  cumulativeReturnUnavailableReason?: string | null;
}

export interface HoldingValue {
  ticker: string;
  exchange: string;
  units: number;
  price?: number | null;
  value?: number | null;
}

export interface ValueAtRiskPoint {
  date: string;
  var: number;
}

export interface VarBreakdown {
  ticker: string;
  name?: string;
  contribution: number;
  scenario_amount_gbp?: number | null;
  relative_change_percent?: number | null;
  relative_drop_percent?: number | null;
  var?: {
    [horizon: string]: number | null;
  };
  sharpe_ratio?: number | null;
}

export interface VarScenario {
  date: string;
  portfolio_return: number;
  loss_percent: number;
}

export interface VarBreakdownResponse {
  breakdown: VarBreakdown[];
  scenarios: VarScenario[];
  varDate: string | null;
  varLossPercent: number | null;
}

export interface ValueAtRiskResponse {
  owner: string;
  as_of: string;
  var: {
    [horizon: string]: number | null;
  };
}

export interface DataQualityGapPeriod {
  start: string;
  end: string;
  missing_business_days: number;
}

export interface DataQualityOutlier {
  date: string;
  value: number;
  z_score: number;
}

export interface TimeseriesQualityPosition {
  ticker: string;
  exchange: string;
  total_points: number;
  first_date: string | null;
  last_date: string | null;
  gap_count: number;
  gaps: DataQualityGapPeriod[];
  duplicate_dates: string[];
  outliers: DataQualityOutlier[];
}

export interface DataQualityTimeseriesResponse {
  count: number;
  positions: TimeseriesQualityPosition[];
}

/**
 * A holding with dates that no stored FX rate covers, in the GBP value series
 * behind performance, max drawdown, alpha and tracking error (#7786).
 * `reason` is "no stored FX rate" when no date could be converted (the holding
 * is left out) or "no stored FX rate on some dates" (only those dates lack a
 * value and are treated like missing prices).
 */
export interface UnconvertedHolding {
  ticker: string;
  currency: string;
  reason: string;
  missing_fx_days?: number;
  first?: string;
  last?: string;
}

/**
 * GBP P&L components of `/performance/{owner}/fx-attribution` (#9804). They
 * add up: local + fx + income + residual + unattributed == pnl.
 */
export interface FxAttributionComponents {
  local_gbp: number;
  fx_gbp: number;
  income_gbp: number;
  /** Trade prices vs the close on trade days, and anything else not a market move. */
  residual_gbp: number;
  /** Market moves that could not be split (FX gaps, trade-implied prices, unknown currency). */
  unattributed_gbp: number;
  pnl_gbp: number;
}

export interface FxAttributionCurrency extends FxAttributionComponents {
  currency: string;
  /** False for GBP (FX is 0 by definition, not measured) and Unknown. */
  fx_applicable: boolean;
}

export interface FxAttributionInstrument extends FxAttributionComponents {
  key: string;
  ticker: string;
  name?: string | null;
  currency: string;
  quote_status: string;
  fx_applicable: boolean;
  unattributed_days: number;
  unattributed_reasons: string[];
}

export interface FxAttribution {
  after: string | null;
  through: string;
  totals: FxAttributionComponents;
  by_currency: FxAttributionCurrency[];
  instruments: FxAttributionInstrument[];
  unconverted_holdings: UnconvertedHolding[];
  /** Always false: the ledger books cash in GBP, so FX on foreign cash is absent. */
  cash_fx_modelled: boolean;
  coverage: {
    ledger_value_gbp: number;
    portfolio_value_gbp: number;
    share: number | null;
    unreconciled_holdings: string[];
  };
}

export interface FxAttributionResponse {
  owner: string;
  /** Null when the owner has no transaction ledger to rebuild. */
  fx_attribution: FxAttribution | null;
}

export interface AlphaSeriesPoint {
  date: string;
  portfolio_cumulative_return: number;
  benchmark_cumulative_return: number;
  excess_cumulative_return: number;
}

/** Return basis of the portfolio side of alpha / tracking error (#9571, #9606). */
export type PortfolioReturnBasis = "total" | "price" | "mixed";

/** A holding left out of the return series for want of closes, with the basis it would have had. */
export interface UnpricedHolding {
  ticker: string;
  return_basis: "total" | "price";
}

/**
 * Basis fields the alpha and tracking-error endpoints add beside their
 * figures (backend `_portfolio_return_basis`). Optional: older backends and
 * responses with no usable series omit them.
 */
export interface PortfolioReturnBasisFields {
  portfolio_return_basis?: PortfolioReturnBasis;
  /** Fraction (0-1) of the priced non-cash value whose returns are price only; null when nothing was priced. */
  portfolio_price_basis_share?: number | null;
  portfolio_unpriced_holdings?: UnpricedHolding[];
}

export interface AlphaResponse extends PortfolioReturnBasisFields {
  alpha_vs_benchmark: number | null;
  benchmark: string;
  portfolio_cumulative_return?: number | null;
  benchmark_cumulative_return?: number | null;
  series?: AlphaSeriesPoint[];
  unconverted_holdings?: UnconvertedHolding[];
}

export interface TrackingErrorPoint {
  date: string;
  portfolio_return: number;
  benchmark_return: number;
  active_return: number;
}

export interface TrackingErrorResponse extends PortfolioReturnBasisFields {
  tracking_error: number | null;
  benchmark: string;
  active_returns?: TrackingErrorPoint[];
  daily_active_standard_deviation?: number | null;
  unconverted_holdings?: UnconvertedHolding[];
}

export interface DrawdownSeriesPoint {
  date: string;
  portfolio_value: number;
  running_max: number;
  drawdown: number;
}

export interface DrawdownExtrema {
  date: string;
  value: number;
  drawdown?: number;
}

export interface MaxDrawdownResponse {
  max_drawdown: number | null;
  series?: DrawdownSeriesPoint[];
  peak?: DrawdownExtrema | null;
  trough?: DrawdownExtrema | null;
  unconverted_holdings?: UnconvertedHolding[];
}

export interface ReturnComparisonResponse {
  owner: string;
  cagr: number | null;
  cash_apy: number | null;
}

export interface InstrumentDetailMini {
  [range: string]: {
    date: string;
    close: number;
    close_gbp: number;
  }[];
}

export interface NewsItem {
  headline: string;
  url: string;
  source?: string | null;
  published_at?: string | null;
  stale?: boolean;
}

export type SectorRegion = 'global' | 'us' | 'uk';

/** Change window for Market Overview: 1M = 30 days, 3M = 90 days. */
export type MarketPeriod = '1D' | '1W' | '1M' | '3M' | '1Y';

/** One sector row of `GET /market/sectors` and `/market/overview` (#9381). */
export interface RegionSectorPerformance {
  sector: string;
  change: number;
  /** `etf`: proxy ETF day change; `basket`: equal-weighted constituents. */
  source: 'etf' | 'basket';
}

export interface RegionSectors {
  region: SectorRegion;
  period?: MarketPeriod;
  sectors: RegionSectorPerformance[];
}

export interface SectorConstituent {
  ticker: string;
  name: string;
  price: number | null;
  change: number | null;
}

/** `GET /market/sectors/{region}/{sector}` (#9381). */
export interface SectorDetail {
  region: SectorRegion;
  sector: string;
  basis: 'etf' | 'basket';
  proxy: { ticker: string; name: string } | null;
  returns: Record<'1D' | '1W' | '1M' | 'YTD', number | null>;
  history: { date: string; value: number }[];
  constituents: SectorConstituent[];
}

export interface IndexPerformance {
  value: number;
  change: number;
  /** Yahoo symbol (`^FTSE`), for the link to the index's detail page. */
  symbol?: string;
  /** When the level was struck (ISO-8601); absent if the provider gave none. */
  as_of?: string;
}

/** `GET /market/indexes`: index level and % change over `period`. */
export interface MarketIndexes {
  period: MarketPeriod;
  indexes: Record<string, IndexPerformance>;
}

/** Points and % change of a benchmark index over one window. */
export interface IndexWindowChange {
  /**
   * Points and % on the GBP level (`value_gbp`), so they agree with each
   * other; `null` when a non-sterling index has no FX rate.
   */
  change: number | null;
  pct: number | null;
  /** The same move on the index's own-currency level. */
  local_change: number;
  local_pct: number;
}

/** One `GET /market/index-summary` row: a price index's level in points. */
export interface IndexSummaryRow {
  name: string;
  symbol: string;
  /** The index's own currency; its % figures are converted from it to GBP. */
  currency: string;
  /** The level in index points, in the index's own currency. */
  value: number;
  /** The level at the latest GBP rate; `null` without an FX rate. */
  value_gbp: number | null;
  as_of: string | null;
  /** `null` when there isn't enough history for that window. */
  changes: Record<'1D' | '1W' | '1M' | '1Y' | '3Y', IndexWindowChange | null>;
  /**
   * 1Y / 3Y total return % (dividends reinvested) in the index's own currency,
   * from a total-return index or a tracker ETF proxy; `null` when unavailable.
   */
  total_return_1y: IndexTotalReturn | null;
  total_return_3y: IndexTotalReturn | null;
}

export interface IndexTotalReturn {
  /** In GBP: converted at daily FX rates when the source isn't sterling. */
  pct: number;
  symbol: string;
  source: 'index' | 'etf';
  /** The source's own currency and the same return in it, before conversion. */
  local_currency: string;
  local_pct: number;
  /** An ETF proxy's annual fee (%), added back to its return; 0 for an index. */
  fee_pct: number;
}

export interface IndexSummary {
  indexes: IndexSummaryRow[];
}

export interface MarketOverview {
  indexes: Record<string, IndexPerformance>;
  sectors: RegionSectorPerformance[];
  headlines: NewsItem[];
  /** Why `headlines` is empty, when it is (#7788). */
  headlines_status?: 'ok' | 'quota_exhausted' | 'unavailable';
}

/**
 * One holding of an instrument, projected by the backend from the same
 * enriched holding row the dashboard uses (#8533). Monetary fields are GBP.
 */
export interface InstrumentPosition {
  owner: string;
  account: string;
  units: number | null;
  market_value_gbp?: number | null;
  /** Legacy alias of `gain_gbp`. */
  unrealised_gain_gbp?: number | null;
  gain_gbp?: number | null;
  gain_pct?: number | null;
  /** Null when the cost basis is unknown or unreliable. */
  cost_basis_gbp?: number | null;
  avg_cost_gbp?: number | null;
  current_price_gbp?: number | null;
  /** Share of the owner's total portfolio value. */
  weight_pct?: number | null;
  acquired_date?: string | null;
  days_held?: number | null;
  cost_basis_source?: string | null;
  cost_basis_warning?: string | null;
  /** Set when cost_basis_source is "estimate" (#10095). */
  cost_basis_estimate_date?: string | null;
  /** Dividends/interest received on this position, GBP (#9038/#10351). */
  income_gbp?: number | null;
  /** True when income_gbp is estimated from dividend history (#10351). */
  income_estimated?: boolean | null;
  /** Capital gain + realised gain + income, GBP; null when any part is unknown. */
  total_return_gbp?: number | null;
  total_return_pct?: number | null;
}

export interface InstrumentDetail {
  ticker?: string | null;
  prices: unknown;
  positions: InstrumentPosition[];
  mini?: InstrumentDetailMini;
  name?: string | null;
  sector?: string | null;
  currency?: string | null;
  /** Annual ongoing charge in %; null when unknown (#7834). */
  ongoing_charge_pct?: number | null;
  instrument_type?: string | null;
  rows?: number | null;
  from?: string | null;
  to?: string | null;
  base_currency?: string | null;
}

/** Why ``GET /instrument/fx-split`` returned no split (``reason``). */
export type FxReturnSplitReason =
  | "sterling_instrument"
  | "unknown_currency"
  | "currency_mismatch"
  | "insufficient_price_history"
  | "missing_fx_rate";

/**
 * Local vs FX split of a non-sterling instrument's GBP price return (#9776).
 * ``local_return + fx_return + cross_term === gbp_return``. All four are
 * ``null`` when ``reason`` is set. ``applicable`` is false for GBP/GBX.
 */
export interface FxReturnSplit {
  ticker: string;
  currency: string;
  applicable: boolean;
  basis: "price";
  reason: FxReturnSplitReason | null;
  start: string | null;
  end: string | null;
  start_rate: number | null;
  end_rate: number | null;
  local_return: number | null;
  fx_return: number | null;
  cross_term: number | null;
  gbp_return: number | null;
}

export interface Transaction {
  owner: string;
  account: string;
  id?: string | null;
  external_id?: string | null;
  date?: string | null;
  kind?: string | null;
  type?: string | null;
  amount_minor?: number | null;
  currency?: string | null;
  security_ref?: string | null;
  ticker?: string | null;
  instrument_name?: string | null;
  shares?: number | null;
  units?: number | null;
  price_gbp?: number | null;
  fees?: number | null;
  /** Stamp duty and FX charge (GBP): parts of ``fees``, not added to it (#10493). */
  stamp_duty?: number | null;
  fx_charge?: number | null;
  comments?: string | null;
  reason?: string | null;
  reason_to_buy?: string | null;
  /**
   * Balancing entry injected by holdings reconciliation rather than a trade the
   * owner actually placed.  Carried by the API contract but previously absent
   * from this interface.
   */
  synthetic?: boolean;
  /** A dividend refresh estimate rather than booked cash (#11086). */
  estimated?: boolean;
  /**
   * An estimate the account's booked income (e.g. an HL income sweep) already
   * covers: it attributes income to a holding but is never counted as income.
   */
  attribution_only?: boolean;
  /** A per-holding part of a booked income sweep, attributed by the owner (#10060). */
  attributed_sweep?: boolean;
  /** Written by "use current price as cost": the price is an estimate, not what was paid (#10095). */
  cost_estimate?: boolean;
  /**
   * Interest this app booked from the account's own rate (#11617), with the
   * rate and period it was generated from. Absent on interest imported from a
   * statement, which is what keeps the two apart.
   */
  generated_interest?: boolean;
  generated_interest_rate?: number | null;
  generated_interest_period?: string | null;
  /**
   * Derived by the backend for SELL rows using Section 104 average cost.
   * `realised_gain_gbp` is null when some units sold have no known cost
   * (`unmatched_units` > 0), e.g. positions held before records begin.
   */
  realised_gain_gbp?: number | null;
  cost_basis_gbp?: number | null;
  proceeds_gbp?: number | null;
  unmatched_units?: number | null;
}

export interface TransactionWithCompliance extends Transaction {
  warnings: string[];
}

export interface PriceEntry {
  Date: string;
  Open?: number | null;
  High?: number | null;
  Low?: number | null;
  Close?: number | null;
  Volume?: number | null;
  Ticker?: string;
  Source?: string;
}

export interface UserConfig {
  hold_days_min?: number;
  max_trades_per_month?: number;
  approval_exempt_types?: string[];
  approval_exempt_tickers?: string[];
  /** Fall-from-peak alert % below a holding's peak since purchase; 0 = off (#11471). */
  peak_drop_alert_pct?: number;
}

export interface Approval {
  ticker: string;
  approved_on: string;
}

export interface ApprovalsResponse {
  approvals: Approval[];
}

export interface TimeseriesSummary {
  ticker: string;
  exchange: string;
  name?: string | null;
  earliest: string;
  latest: string;
  completeness: number;
  latest_source?: string | null;
  main_source?: string | null;
}

export interface DataExplorerEntry {
  name: string;
  path: string;
  type: "dir" | "file";
  size: number | null;
  modified: string;
}

export interface DataExplorerDirectory {
  path: string;
  entries: DataExplorerEntry[];
}

export interface DataExplorerFile {
  path: string;
  size: number;
  modified: string;
  truncated: boolean;
  content: string;
}

export interface InstrumentMetadata {
  ticker: string;
  exchange?: string | null;
  name: string;
  /** Listing/domicile region, e.g. derived from the exchange on refresh. */
  region?: string | null;
  /** User override for where the money is invested; wins over `region` (#9296). */
  exposure_region?: string | null;
  /**
   * Read-only, from `GET /instrument/admin`: the region allocation views use
   * (`exposure_region`, else the fund-name rule, else `region`). Never sent back.
   */
  effective_region?: string | null;
  sector?: string | null;
  grouping?: string | null;
  currency?: string | null;
  instrument_type?: string | null;
  instrumentType?: string | null;
  isin?: string | null;
  asset_class?: string | null;
  industry?: string | null;
  /** Morningstar SecId of this listing, e.g. 0P0000AATZ. */
  morningstar_id?: string | null;
  /** Alternate listing used as the price source (#9657). */
  price_source?: { ticker?: string | null; exchange?: string | null } | null;
}

export interface QuoteRow {
  name: string | null;
  symbol: string;
  last: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  change: number | null;
  changePct: number | null;
  volume: number | null;
  marketTime: string | null;
  marketState: string;
  /** ISO currency code from the quote provider, when available (#7218). */
  currency?: string | null;
  /** Provider instrument classification, e.g. "INDEX", "EQUITY", "ETF". */
  quoteType?: string | null;
}

export interface MoverRow {
  ticker: string;
  name: string;
  change_pct: number;
  last_price_gbp?: number | null;
  last_price_date?: string | null;
  market_value_gbp?: number | null;
  instrument_type?: string | null;
}

export type Alert = {
  ticker: string;
  change_pct: number;
  message: string;
  timestamp: string;
};

export type Nudge = {
  id: string;
  message: string;
  timestamp: string;
};

export interface ScenarioEvent {
  id: string;
  name: string;
  /** Risk factors the event exercised (e.g. "rates", "fx"); [] when untagged. */
  risk_factors?: string[];
}

export interface ScenarioHorizonResult {
  baseline_total_value_gbp: number | null;
  shocked_total_value_gbp: number | null;
  /** Share of invested value with real price history for the event (0-100). */
  coverage_pct?: number | null;
  /** "total" unless some return used was price-only; null when there is no value (#9510). */
  return_basis?: "total" | "price" | null;
  /** Tickers whose returns were price-only for this horizon. */
  price_return_tickers?: string[];
}

export interface ScenarioResult {
  owner: string;
  horizons: Record<string, ScenarioHorizonResult>;
}

/** One owner's result from `GET /scenario/fx` (#9725). All values are GBP. */
export interface FxScenarioResult {
  owner: string;
  baseline_total_value_gbp: number;
  shocked_total_value_gbp: number;
  delta_gbp: number;
  /** Baseline GBP value of the holdings quoted in the shocked currency. */
  exposed_value_gbp: number;
  /** Holdings not shocked because their quote currency is unknown. */
  skipped_unknown_currency: number;
  /** Holdings with no usable FX rate, left out of both totals. */
  unconverted_holdings: UnconvertedHolding[];
}

export type ComplianceResult = {
  owner: string;
  warnings: string[];
  trade_counts: Record<string, number>;
  hold_countdowns?: Record<string, number>;
  trades_this_month?: number;
  trades_remaining?: number;
};

export interface ScreenerResult {
  rank: number;
  ticker: string;
  name?: string | null;
  sector?: string | null;
  /** Provider that supplied the fundamentals, e.g. "yahoo". */
  source?: string | null;
  /** ISO date the fundamentals were fetched from `source`. */
  as_of?: string | null;
  peg_ratio: number | null;
  pe_ratio: number | null;
  de_ratio: number | null;
  lt_de_ratio: number | null;
  interest_coverage: number | null;
  current_ratio: number | null;
  quick_ratio: number | null;
  fcf: number | null;
  eps: number | null;
  gross_margin: number | null;
  operating_margin: number | null;
  net_margin: number | null;
  ebitda_margin: number | null;
  roa: number | null;
  roe: number | null;
  roi: number | null;
  dividend_yield: number | null;
  dividend_payout_ratio: number | null;
  beta: number | null;
  shares_outstanding: number | null;
  float_shares: number | null;
  market_cap: number | null;
  high_52w: number | null;
  low_52w: number | null;
  avg_volume: number | null;
  pb_ratio?: number | null;
  ps_ratio?: number | null;
  ev_ebitda?: number | null;
  book_value?: number | null;
  book_value_as_of?: string | null;
  forward_pe?: number | null;
  total_debt?: number | null;
  total_cash?: number | null;
  net_debt?: number | null;
  price?: number | null;
  currency?: string | null;
  financial_currency?: string | null;
  revenue?: number | null;
  revenue_growth?: number | null;
  earnings_growth?: number | null;
  ebitda?: number | null;
  /** Net debt / trailing EBITDA; null unless EBITDA is positive. */
  net_debt_to_ebitda?: number | null;
  /** Original public-company Altman Z: below 1.8 distress, above 3 safe. */
  altman_z?: number | null;
  /** Fiscal period end of the annual statements behind `altman_z`. */
  statements_as_of?: string | null;
  instrument_type?: string | null;
}

/**
 * Annualised figures for one window and currency from GET
 * /screener/risk-return (allotmint-pro#724). Fractions (0.18 = 18%);
 * volatility is from weekly returns, max_drawdown is negative.
 */
export interface RiskReturnStats {
  return: number | null;
  volatility: number | null;
  sharpe: number | null;
  max_drawdown: number | null;
}

/** One window's figures in GBP and in the listing's own currency. */
export interface RiskReturnWindow {
  gbp: RiskReturnStats | null;
  local: RiskReturnStats | null;
}

/**
 * "total": dividends reinvested throughout; "partial": dividends only
 * recorded from part-way through the longest window; "price": price only.
 */
export type RiskReturnBasis = "total" | "partial" | "price";

export interface RiskReturnRow {
  /** Normalised ticker (a bare US symbol comes back with ".N"). */
  ticker: string;
  /** The ticker exactly as requested, e.g. "SPY" for "SPY.N". */
  requested?: string | null;
  name?: string | null;
  currency: string | null;
  currency_source?: "metadata" | "exchange_default" | string | null;
  return_basis: RiskReturnBasis;
  first_date: string | null;
  last_date: string | null;
  /** Keyed by window length in years ("3", "5", "10"); null when history is too short. */
  windows: Record<string, RiskReturnWindow | null>;
  notes: string[];
}

export interface ScreenerRiskReturn {
  as_of: string | null;
  /** Mean Bank Rate over each window, as a fraction, keyed by years. */
  risk_free: Record<string, number | null>;
  method: string;
  rows: RiskReturnRow[];
  /** Tickers with no stored prices (and not fetched). */
  missing: string[];
  /** Tickers fetched by this call (fetch_missing only). */
  fetched: string[];
}

/** NAV freshness from the valuation profile (allotmint#9197). */
export type NavStatus = 'current' | 'stale' | 'undated';

/**
 * Valuation profile from GET /screener/valuation (allotmint-pro#259).
 * Ratios are fractions (0.05 = 5%); a value no source supplies is null.
 */
/**
 * The index an instrument is compared with. `source` is "none" when no
 * comparable benchmark applies (bond, cash, commodity or unclassifiable
 * funds); `ticker` and `name` are then null and `note` says why.
 */
export interface BenchmarkInfo {
  ticker: string | null;
  name: string | null;
  source: string;
  asset_class?: string | null;
  asset_class_basis?: string | null;
  note?: string | null;
}

export interface InstrumentValuation {
  ticker: string;
  name: string | null;
  instrument_type: string | null;
  is_closed_end_fund: boolean;
  price: number | null;
  price_currency: string | null;
  valuation: {
    pe_ratio: number | null;
    forward_pe: number | null;
    pb_ratio: number | null;
    ev_ebitda: number | null;
  };
  nav: {
    nav_per_share: number | null;
    currency: string | null;
    as_of: string | null;
    /** "metadata" | "reported_book_value" | null */
    source: string | null;
    /** price / NAV - 1: negative is a discount. */
    premium_discount: number | null;
    /** Days since as_of; null when undated. Absent from older servers. */
    age_days?: number | null;
    /** The configured NAV age limit, in days. */
    max_age_days?: number | null;
    /** Only a "current" NAV's premium/discount is reliable. */
    status?: NavStatus | null;
  };
  income: {
    dividend_yield: number | null;
    payout_ratio: number | null;
    dividend_cover: number | null;
  };
  balance_sheet: {
    currency: string | null;
    total_debt: number | null;
    total_cash: number | null;
    net_debt: number | null;
    net_gearing: number | null;
    /** Percent, as Yahoo reports it (45.4 = 45.4%). */
    debt_to_equity: number | null;
  };
  benchmark: BenchmarkInfo;
  risk: {
    volatility_1y: number | null;
    beta_3y: number | null;
    beta_weeks: number | null;
    beta_provider: number | null;
    max_drawdown: number | null;
    max_drawdown_peak: string | null;
    max_drawdown_trough: string | null;
    history_start: string | null;
    history_end: string | null;
    history_years: number | null;
  };
  data_quality: {
    price_last_date: string | null;
    price_stale: boolean | null;
    suspect_moves: { date: string; change: number }[];
    warnings: string[];
    price_snapshot?: { is_stale: boolean | null; last_price_date: string | null };
  };
}

export type CreditRiskBand = 'high' | 'watch' | 'low' | 'unknown';

/** One credit-risk input: its value, the threshold it is judged against, and its provenance. */
export interface CreditRiskSignal {
  value: number | null;
  threshold: number | null;
  as_of: string | null;
  source: string | null;
}

export interface CreditSpreadReading {
  value: number | null;
  date: string | null;
  percentile: number | null;
  change_13w_pp?: number | null;
}

/**
 * Per-company credit/distress verdict from GET /screener/credit-risk
 * (allotmint-pro get_credit_risk). ``reasons`` and ``mitigations`` are
 * English sentences from the backend; signal fractions are 0.05 = 5%.
 */
export interface InstrumentCreditRisk {
  result: {
    ticker: string;
    name: string | null;
    sector: string | null;
    band: CreditRiskBand;
    // Passed through from allotmint-pro unchanged, so the lists may be absent.
    reasons?: string[];
    mitigations?: string[];
    signals?: Record<string, CreditRiskSignal>;
    not_applicable: boolean;
    data_gaps?: string[];
    statements_as_of: string | null;
    financial_currency: string | null;
  };
  market_context: {
    available: boolean;
    reason?: string;
    units?: string;
    series?: Record<string, CreditSpreadReading>;
  } | null;
}

/**
 * Technical indicators from GET /screener/technicals, computed from daily closes.
 * Percentages are fractions (0.05 = 5%); price levels are in the quote's units.
 * An indicator without enough history is null.
 */
export interface InstrumentTechnicals {
  ticker: string;
  name: string | null;
  price: number | null;
  price_currency: string | null;
  as_of: string | null;
  moving_averages: {
    sma_20: number | null;
    sma_50: number | null;
    sma_200: number | null;
    vs_sma_20: number | null;
    vs_sma_50: number | null;
    vs_sma_200: number | null;
    /** "uptrend" | "downtrend" | "mixed" */
    trend: string | null;
    /** "golden" | "death" */
    cross_state: string | null;
    last_cross: string | null;
    last_cross_date: string | null;
  };
  rsi: {
    value: number | null;
    period: number;
    /** "overbought" | "oversold" | "neutral" */
    zone: string | null;
  };
  macd: {
    macd: number | null;
    signal: number | null;
    histogram: number | null;
    /** "bullish" | "bearish" */
    last_crossover: string | null;
    last_crossover_date: string | null;
  };
  bollinger: {
    upper: number | null;
    middle: number | null;
    lower: number | null;
    /** 0 = lower band, 1 = upper band. */
    percent_b: number | null;
    bandwidth: number | null;
  };
  range_52w: {
    high: number | null;
    high_date: string | null;
    low: number | null;
    low_date: string | null;
    /** 0 = at the low, 1 = at the high. */
    position: number | null;
    from_high: number | null;
  };
  returns: Record<string, number | null>;
  relative_strength: {
    benchmark: BenchmarkInfo;
    excess_3m: number | null;
    excess_1y: number | null;
  };
  signals: string[];
  data_quality: {
    price_last_date: string | null;
    price_stale: boolean | null;
    data_points: number;
    warnings: string[];
  };
}

export interface SyntheticHolding {
  ticker: string;
  units: number;
  price?: number;
  purchase_date?: string;
}

export interface VirtualPortfolio {
  id?: number;
  name: string;
  accounts: string[];
  holdings: SyntheticHolding[];
}

export type TrailAnalyticsEvent = "view" | "task_started" | "task_completed";
export type VirtualPortfolioAnalyticsEvent =
  | "view"
  | "create"
  | "update"
  | "delete"
  | "select";

export type AnalyticsSource = "trail" | "virtual_portfolio";
export type AnalyticsEventName =
  | TrailAnalyticsEvent
  | VirtualPortfolioAnalyticsEvent;

export interface AnalyticsEventPayload {
  source: AnalyticsSource;
  event: AnalyticsEventName;
  metadata?: Record<string, unknown>;
  occurred_at?: string;
  user?: string | null;
}

export interface AnalyticsFunnelStep {
  event: string;
  count: number;
}

export interface AnalyticsFunnelSummary {
  source: AnalyticsSource;
  total_events: number;
  unique_users: number;
  first_event_at: string | null;
  last_event_at: string | null;
  steps: AnalyticsFunnelStep[];
  other_events?: Record<string, number> | null;
}

export interface TradingSignal {
  ticker: string;
  name?: string;
  sector?: string | null;
  action: 'buy' | 'sell' | 'BUY' | 'SELL';
  reason: string;
  confidence?: number;
  rationale?: string;
  currency?: string | null;
  instrument_type?: string | null;
  factors?: string[];
  /**
   * Names of compliance/screening checks that were skipped because
   * allotmint-pro is not installed, e.g. ["compliance", "fundamental_screen"].
   * Empty (or absent) when every applicable check ran.
   */
  checks_skipped?: string[];
}

export interface TradingAgentSettings {
  rsi_buy: number | null;
  rsi_sell: number | null;
  rsi_window: number;
  ma_short_window: number;
  ma_long_window: number;
  pe_max: number | null;
  de_max: number | null;
  min_sharpe: number | null;
  max_volatility: number | null;
}

/** A signal that crossed a threshold but was blocked by compliance. */
export interface BlockedTradingSignal {
  ticker: string;
  action: 'BUY' | 'SELL';
  /** Warnings the proposed trade would introduce, each prefixed with its owner. */
  reasons: string[];
  /** True when the owner's compliance baseline failed, so the block is fail-closed. */
  baseline_failed?: boolean;
}

export interface TradingSignalsReport {
  signals: TradingSignal[];
  blocked: BlockedTradingSignal[];
}

/** Trend watch (#10476): a weekly review list of held positions whose trend turned. */
export type TrendWatchVerdict =
  | 'idiosyncratic_deterioration'
  | 'market_wide_move'
  | 'data_problem'
  | 'inconclusive';

export interface TrendWatchEvidence {
  tool: string;
  finding: string;
  value: string;
  /** "total", "price", "n/a", or "not stated" for a relative figure with no basis given. */
  return_basis?: string;
  source: string;
}

export interface TrendWatchToolCall {
  tool: string;
  arguments: Record<string, unknown>;
  is_error: boolean;
  result: string;
}

export interface TrendWatchDataIssue {
  id?: string | null;
  type?: string | null;
  severity?: string | null;
  description?: string | null;
  suggested_fix?: string | null;
}

export interface TrendWatchItem {
  rank: number;
  ticker: string;
  name?: string | null;
  instrument_type?: string | null;
  muted: boolean;
  change_score: number;
  verdict: TrendWatchVerdict;
  verdict_label: string;
  detection: {
    as_of?: string | null;
    active: string[];
    new: string[];
    values: Record<string, number | string | null>;
  };
  context: {
    market_value_gbp?: number | null;
    portfolio_share?: number | null;
    cost_basis_gbp?: number | null;
    gain_gbp?: number | null;
    gain_pct?: number | null;
    cgt_note?: string | null;
  };
  data_issues?: TrendWatchDataIssue[];
  investigation: {
    status: string;
    summary?: string | null;
    evidence: TrendWatchEvidence[];
    tool_calls: TrendWatchToolCall[];
    notes: string[];
  };
}

export interface TrendWatchHorizon {
  days: number;
  flags: number;
  flag_falls: number;
  flag_fall_rate: number | null;
  weeks: number;
  base_falls: number;
  base_rate: number | null;
}

export interface TrendWatchBacktest {
  tickers_tested: number;
  excluded: Record<string, string>;
  return_basis: Record<string, number>;
  horizons: Record<string, TrendWatchHorizon>;
}

export interface TrendWatchReport {
  owner: string;
  run_date: string;
  generated_at: string;
  disclaimer: string;
  holdings_checked: number;
  not_flagged?: number;
  items: TrendWatchItem[];
  skipped: { ticker: string; reason: string }[];
  mutes: string[];
  backtest: TrendWatchBacktest | null;
}

export interface TradingPageData {
  signals: TradingSignal[];
  /** Signals compliance blocked; absent when the backend didn't report them. */
  blocked?: BlockedTradingSignal[];
  settings: TradingAgentSettings;
}

export interface OpportunityEntry extends MoverRow {
  side: 'gainers' | 'losers';
  signal?: TradingSignal | null;
}

export interface CustomQuery {
  start?: string;
  end?: string;
  owners?: string[];
  tickers?: string[];
  metrics?: string[];
}

export interface SavedQuery {
  id: string;
  name: string;
  params: CustomQuery;
}

/**
 * Per-owner targets (percent) and drift band (pp). Keys are asset classes or,
 * for Bond/Commodity, sub-classes such as "long_gilts" or "gold" (#9543).
 */
export interface AllocationPolicy {
  targets: Record<string, number>;
  tolerance_pct: number;
  /**
   * Count cash as part of the short_gilts sleeve (#11463). Only sent and
   * returned when true; a PUT that omits it keeps the saved value.
   */
  cash_with_short_gilts?: boolean;
  /**
   * Count holdings marked commodity_equity (gold miners, oil producers) as
   * Commodity (#11468). Defaults to true; only sent and returned when false,
   * and a PUT that omits it keeps the saved value.
   */
  commodity_equities_as_commodity?: boolean;
  /**
   * List a holding held in several accounts once in the drift table, with
   * each account's value (#11480). Defaults to true; only sent and returned
   * when false, and a PUT that omits it keeps the saved value.
   */
  group_positions_by_ticker?: boolean;
}

/** A named target allocation on the strategy page (#9653). */
export interface Strategy {
  id: string;
  name: string;
  description: string;
  /** Origin of a built-in strategy (author, book, preset); empty for user strategies. */
  source: string;
  /** How a built-in maps to UK/GBP instruments; empty for user strategies. */
  uk_mapping: string;
  targets: Record<string, number>;
  /** Built-ins are read-only: apply or duplicate them, never edit or delete. */
  builtin: boolean;
  created?: string;
  updated?: string;
  duplicated_from?: string;
  /** Set on another owner's strategy: apply or duplicate it, never edit or delete. */
  shared_by?: string;
}

/** The strategy last applied to the owner's targets. */
export interface ActiveStrategy {
  id: string;
  name: string;
  builtin: boolean;
  /** False once a user strategy has been deleted since it was applied. */
  exists: boolean;
  applied_targets: Record<string, number>;
  applied_at: string | null;
  /** The saved targets differ from those applied. */
  modified: boolean;
  /** The strategy itself was edited after it was applied. */
  strategy_changed: boolean;
}

export interface StrategyList {
  strategies: Strategy[];
  active: ActiveStrategy | null;
}

/** One horizon of a strategy stress row (#9824); percentages, null when unknown. */
export interface StrategyStressHorizon {
  /** Return over the horizon in percent; null when any sleeve has no data. */
  return_pct: number | null;
  /** Share of the weights (or, for the portfolio, of invested value) with data, 0-100. */
  coverage_pct: number | null;
  /** "total" or "price" (some series has no stored dividends); null with no value. */
  return_basis: string | null;
  /** Sleeves with no stand-in data for this horizon. */
  missing: string[];
}

export interface StrategyStressRow {
  id: string;
  name: string;
  builtin: boolean;
  targets: Record<string, number>;
  horizons: Record<string, StrategyStressHorizon>;
  /** Sleeve -> the stand-in series used for it. */
  series: Record<string, string[]>;
}

/** A saved what-if portfolio (#12206). Hypothetical: never real holdings. */
export interface SavedScenarioHolding {
  ticker: string;
  name?: string | null;
  units: number;
  market_value_gbp: number | null;
}

export interface SavedScenario {
  id: string;
  name: string;
  holdings: SavedScenarioHolding[];
  created_at: string;
  updated_at: string;
}

/** A saved scenario replayed through a stress event, beside the portfolio row. */
export interface StrategyStressScenarioRow {
  id: string;
  name: string;
  hypothetical: true;
  baseline_total_value_gbp: number;
  horizons: Record<string, StrategyStressHorizon>;
}

/** `POST /strategies/{owner}/stress`: every strategy and the portfolio through one event. */
export interface StrategyStressResult {
  event: { id: string | null; name: string | null; date: string };
  horizons: string[];
  portfolio: {
    baseline_total_value_gbp: number;
    horizons: Record<string, StrategyStressHorizon>;
  } | null;
  /** Saved what-if portfolios requested via `scenario_ids` (#12206). */
  scenarios?: StrategyStressScenarioRow[];
  strategies: StrategyStressRow[];
  /** allotmint-pro is extending the stand-in history. */
  pro_history: boolean;
  disclaimer: string;
}

export interface StrategyInput {
  name: string;
  description?: string;
  targets: Record<string, number>;
}

export interface RebalanceClassRow {
  /** Asset class or sub-class key the row is bucketed by. */
  asset_class: string;
  /**
   * Parent class of a sub-class row; equal to ``asset_class`` on a split
   * class's "no sub-class" row; null/absent on whole-class rows.
   */
  parent?: string | null;
  label: string;
  current_value: number;
  current_pct: number;
  target_pct: number | null;
  drift_pct: number | null;
  in_band: boolean | null;
  /** Positions in this bucket, largest first; unpriced ones last. */
  holdings?: RebalancePosition[];
}

/** One account's part of a position in a drift row. */
export interface RebalancePositionAccount {
  account_id: string;
  account: string;
  /** Null when the account's holding has no GBP price. */
  value_gbp: number | null;
  pct: number | null;
  /** Start of the current continuous holding (ISO date); null when the ledger cannot say. */
  held_since?: string | null;
  days_held?: number | null;
}

/**
 * One instrument within a drift row: held in one account, or, when the
 * policy groups positions by ticker (#11480), in all the accounts listed in
 * ``accounts`` with the value and share summed.
 */
export interface RebalancePosition {
  ticker: string;
  name: string | null;
  /** The account holding it; null when several accounts do. */
  account_id: string | null;
  account: string | null;
  /** Null when no account has a GBP price; it is then left out of the totals. */
  value_gbp: number | null;
  /** Share of the plan's total value, the same base as ``current_pct``. */
  pct: number | null;
  /** Each account's part, largest first; absent from older backends. */
  accounts?: RebalancePositionAccount[];
  /** Longest known holding across its accounts; null when none is known. */
  held_since?: string | null;
  days_held?: number | null;
}

/** A whole asset class, with a split class's sub-classes summed. */
export interface RebalanceClassTotal {
  asset_class: string;
  label: string;
  current_value: number;
  current_pct: number;
  /** Sum of the class's targets; null when no targets are set. */
  target_pct: number | null;
  drift_pct: number | null;
  holdings?: RebalancePosition[];
}

export interface RebalanceTrade {
  account_id: string;
  account: string;
  asset_class: string;
  action: "buy" | "sell";
  amount: number;
  ticker: string | null;
  /** Display name of the suggested instrument, when the holding has one. */
  name: string | null;
}

export interface RebalanceAccount {
  id: string;
  label: string;
  value: number;
  cash: number;
  /** A cash ISA or bank savings account: nothing can be bought in it. */
  cash_only?: boolean;
}

/** Current weight of a held sub-class, reported whatever the policy level. */
export interface RebalanceSubClassRow {
  asset_class: string;
  parent: string;
  label: string;
  current_value: number;
  current_pct: number;
}

/** A holding with no asset class; symbol/exchange address its metadata. */
export interface UnclassifiedHolding {
  ticker: string;
  symbol: string;
  exchange: string | null;
  name: string | null;
  value: number;
}

export interface RebalancePlan {
  policy: AllocationPolicy;
  total_value: number;
  /** Negative values (overdrawn cash) left out of `total_value`; zero or less (#11963). */
  excluded_negative_value?: number;
  /** When the stored prices behind the values are from (#12074). */
  price_times?: { quote_time: string | null; close_date: string | null };
  classes: RebalanceClassRow[];
  /** Whole-class totals, so a sub-class policy still shows the overall mix. */
  class_totals?: RebalanceClassTotal[];
  sub_classes?: RebalanceSubClassRow[];
  unclassified_value: number;
  unclassified_pct: number;
  /** Holdings in the unclassified bucket, largest first (#9495). */
  unclassified_holdings?: UnclassifiedHolding[];
  unpriced_tickers: string[];
  accounts: RebalanceAccount[];
  /** Every account the owner has, even when the plan covers only some of them. */
  available_accounts?: { id: string; label: string }[];
  trades: RebalanceTrade[];
  unfunded_amount: number;
  notes: string[];
  /** Whole-portfolio value; present only when the owner has sleeves (#9813). */
  portfolio_total?: number;
  /** Core first, then each sleeve; present only when the owner has sleeves. The plan above is the core's. */
  sleeves?: RebalanceSleeveRow[];
}

/** A sleeve's actual vs target share of the whole portfolio (#9813). */
export interface RebalanceSleeveRow {
  id: string;
  name: string;
  size_target_pct: number;
  current_value: number;
  size_current_pct: number;
  size_drift_pct: number;
  /** Allowed size drift (pp): the drift tolerance or 25% of the target, whichever is smaller. */
  size_band_pct: number;
  in_band: boolean | null;
  strategy: SleeveStrategy | null;
  /** The sleeve's own drift and trades; absent on the core row (the top-level plan). */
  plan?: RebalancePlan;
}

/** The strategy a sleeve's targets came from. */
export interface SleeveStrategy {
  id: string;
  name: string;
  applied_at?: string | null;
}

/** A share of the portfolio with its own targets (#9813). The core is sized by the rest. */
export interface Sleeve {
  id: string;
  name: string;
  size_pct: number;
  targets: Record<string, number>;
  strategy: SleeveStrategy | null;
}

export interface SleeveHolding {
  ticker: string;
  name: string | null;
  sector?: string | null;
  value: number;
  sleeve_id: string;
}

export interface SleeveList {
  sleeves: Sleeve[];
  /** Ticker -> sleeve id; untagged tickers are in the core. */
  assignments: Record<string, string>;
  holdings: SleeveHolding[];
  /** Why stored sleeves were ignored on load (e.g. sizes no longer leave room for the core). */
  warnings?: string[];
}

export interface SleeveInput {
  name?: string;
  size_pct?: number;
  targets?: Record<string, number>;
  strategy_id?: string;
}

export interface NewCashPlan {
  account_id: string;
  account: string;
  trades: RebalanceTrade[];
  keep_as_cash: number;
}

/** Per-owner investment plan record (#9547): the owner's target and its rationale. */
export interface InvestmentPlanTarget {
  class: string;
  weight_pct: number;
}

export interface InvestmentPlanVehicle {
  ticker?: string;
  note?: string;
}

export interface InvestmentPlanAssumption {
  key: string;
  value?: string | number | boolean | null;
  note?: string;
}

export interface InvestmentPlanDecision {
  /** Set for decisions logged through the decision journal (#10481). */
  id?: string;
  date: string;
  decision: string;
  alternatives: string[];
  reason?: string;
}

export interface InvestmentPlanEvidence {
  as_of: string;
  metric: string;
  value: string | number;
  basis?: string;
  source?: string;
}

/** Owner-stated level for risk tolerance and capacity for loss (#9760). */
export type InvestmentPlanProfileLevel = 'low' | 'medium' | 'high';

export interface InvestmentPlanProfileRating {
  level: InvestmentPlanProfileLevel;
  note?: string;
}

export type InvestmentPlanGoalPurpose =
  | 'retirement'
  | 'education'
  | 'house_deposit'
  | 'income'
  | 'general_wealth'
  | 'other';

export interface InvestmentPlanGoal {
  name: string;
  purpose: InvestmentPlanGoalPurpose;
  target_date?: string;
  amount_gbp?: number;
  priority?: number;
  note?: string;
}

/** Owner-authored investor profile (#9760): recorded facts, never scored. */
export interface InvestmentPlanProfile {
  risk_tolerance?: InvestmentPlanProfileRating;
  capacity_for_loss?: InvestmentPlanProfileRating;
  goals: InvestmentPlanGoal[];
}

export interface InvestmentPlan {
  owner: string;
  version: number;
  updated: string;
  status: "draft" | "active" | "superseded";
  summary: string;
  target: InvestmentPlanTarget[];
  vehicles: Record<string, InvestmentPlanVehicle[]>;
  assumptions: InvestmentPlanAssumption[];
  decisions: InvestmentPlanDecision[];
  open_questions: string[];
  evidence: InvestmentPlanEvidence[];
  review: { next_review?: string; triggers: string[] };
  profile?: InvestmentPlanProfile;
  disclaimer: string;
}

/** A decision-journal leg (#10481): the option taken or an alternative; no ticker means cash at 0%. */
export interface DecisionLeg {
  role: "chosen" | "alternative";
  label: string;
  ticker?: string | null;
}

export interface DecisionExpectation {
  text: string;
  check?: { leg: string; outperforms: string };
}

export interface DecisionLegOutcome extends DecisionLeg {
  basis?: string;
  start_date?: string;
  end_date?: string;
  return_pct?: number;
  value_gbp?: number;
}

export interface DecisionReview {
  horizon_months: number;
  due: string;
  run_on: string;
  legs: DecisionLegOutcome[];
  comparisons: { alternative: string; difference_gbp?: number }[];
  return_basis?: string;
  expectation_outcome: "met" | "not_met" | "unclear";
  summary: string[];
  lesson?: string;
}

export interface DecisionJournalEntry {
  id: string;
  date: string;
  kind: "trade" | "plan_change" | "other";
  source_ref?: string;
  amount_gbp?: number;
  legs: DecisionLeg[];
  expectation?: DecisionExpectation;
  snapshot: Record<string, unknown>;
  review_due: string[];
  reviews: DecisionReview[];
}

/** A qualifying trade not yet logged or dismissed. */
export interface UnloggedChange {
  source_ref: string;
  date: string;
  type: "BUY" | "SELL";
  ticker: string;
  account?: string;
  amount_gbp: number;
  price_gbp?: number;
}

/** How the option taken ended against one kind of alternative, on one return basis (#10489). */
export interface DecisionPatternRow {
  alternative: "cash" | "same_instrument" | "other";
  return_basis: string;
  comparisons: number;
  above: number;
  below: number;
  level: number;
  first_date: string;
  last_date: string;
}

export interface DecisionPatternGroup {
  kind: DecisionJournalEntry["kind"];
  trade_type?: string;
  trend_watch: "flagged" | "not_flagged" | "unknown";
  horizon_months: number;
  rows: DecisionPatternRow[];
  split_by_basis: boolean;
}

/** Counts across reviewed decisions; groups only list rows with at least `min_reviewed` comparisons. */
export interface DecisionPatterns {
  min_reviewed: number;
  reviewed_entries: number;
  groups: DecisionPatternGroup[];
}

export interface DecisionJournalResponse {
  settings: { threshold_gbp: number };
  entries: DecisionJournalEntry[];
  unlogged: UnloggedChange[];
  patterns?: DecisionPatterns;
}

/** A pre-filled, unsaved draft; `reason` is always blank for the owner to write. */
export interface DecisionDraft {
  id: string;
  kind: DecisionJournalEntry["kind"];
  source_ref?: string | null;
  date: string;
  decision: string;
  alternatives: string[];
  reason: string;
  amount_gbp?: number | null;
  legs: DecisionLeg[];
  snapshot: Record<string, unknown>;
}

/** GET/PUT /plans/{owner}: the plan plus its comparison with the rebalance targets. */
export interface InvestmentPlanResponse {
  plan: InvestmentPlan;
  warnings: string[];
  rebalance: {
    rebalance_targets: Record<string, number>;
    tolerance_pct: number;
    /** The plan target in the rebalance policy's vocabulary (rolled up when needed). */
    plan_targets: Record<string, number>;
    matches: boolean;
    /** True when the rebalance policy accepts the plan's class keys verbatim. */
    copy_supported: boolean;
    /** The rebalance targets as plan classes, or null when a target has no plan class. */
    rebalance_as_plan?: Record<string, number> | null;
  };
  /** The strategy whose targets equal the plan's, if any (#9653). */
  strategy?: { id: string; name: string; builtin: boolean } | null;
  /** Derived, not stored (#9760): age from person.json dob, years to each dated goal (by goal index). */
  horizon?: {
    age: number | null;
    goals: { index: number; name: string; years_to_goal: number }[];
  };
}

/** One row of a plan brief's deterministic drift table (#10475). */
export interface PlanBriefDriftRow {
  class: string;
  label: string;
  current_value_gbp: number;
  current_pct: number;
  target_pct: number | null;
  drift_pp: number | null;
  drift_gbp: number | null;
  status: 'over' | 'under' | 'in_band' | 'untargeted';
}

export interface PlanBriefEvidence {
  tool: string;
  field?: string | null;
  value?: unknown;
  source?: string | null;
  as_of?: string | null;
}

export interface PlanBriefTrigger {
  trigger: string;
  verdict: 'fired' | 'not_fired' | 'cant_evaluate';
  reason: string;
  evidence: PlanBriefEvidence[];
}

/** A saved plan-drift brief (#10475): facts and arithmetic only, never advice. */
export interface PlanBrief {
  id: string;
  owner: string;
  as_of: string;
  generated_at: string;
  drift: {
    basis: string;
    tolerance_pct: number;
    total_value_gbp: number;
    rows: PlanBriefDriftRow[];
    out_of_band: string[];
    rebalance_targets_match: boolean | null;
  };
  cash: {
    account_id: string;
    account: string;
    cash_gbp: number;
    uninvested_since: string | null;
    days_uninvested: number | null;
  }[];
  stale_evidence: { metric: string; as_of: string; age_days: number }[];
  review: {
    next_review: string | null;
    due: boolean;
    days_overdue: number | null;
    open_questions: string[];
  };
  changes: {
    since: string;
    contributions_gbp: number;
    withdrawals_gbp: number;
    purchases_gbp: number;
    sales_gbp: number;
    big_movers: { ticker: string; change_pct: number }[];
  };
  /**
   * How the saved retirement plan's verdict moved since `since` (#12079),
   * from the verdicts the Dashboard stored; null (or absent on older briefs)
   * when none was stored in the window.
   */
  retirement_verdict?: PlanBriefVerdictChange | null;
  triggers: PlanBriefTrigger[];
  prose: string;
  prose_source: 'agent' | 'deterministic';
  disclaimer: string;
}

/** The retirement verdict's move over a brief's window (#12079). */
export interface PlanBriefVerdictChange {
  since: string;
  as_of: string;
  previous: { run_out_year: number | null; end_year: number; lowest_money_gbp: number };
  current: { run_out_year: number | null; end_year: number; lowest_money_gbp: number };
  change_gbp: number;
  parts_gbp: Record<'time' | 'ledger' | 'markets' | 'spending' | 'assumptions', number>;
  /** What the stored parts don't explain, so the parts and this add up to the change. */
  unexplained_gbp: number;
}

export interface PlanBriefSummary {
  id: string;
  as_of: string;
  generated_at: string;
  total_value_gbp: number | null;
  out_of_band: string[];
  triggers_fired: number;
  review_due: boolean;
}

export interface Quest {
  id: string;
  title: string;
  xp: number;
  completed: boolean;
}

export interface QuestResponse {
  quests: Quest[];
  xp: number;
  streak: number;
}

export interface TrailTask {
  id: string;
  title: string;
  type: "daily" | "once";
  commentary: string;
  completed: boolean;
}

export interface TrailCompletionTotals {
  completed: number;
  total: number;
}

export interface TrailResponse {
  tasks: TrailTask[];
  xp: number;
  streak: number;
  daily_totals: Record<string, TrailCompletionTotals>;
  today: string;
}

export interface ReportTemplateColumnMetadata {
  key: string;
  label: string;
  type: string;
}

export interface ReportTemplateSectionMetadata {
  id: string;
  title: string;
  description?: string | null;
  source: string;
  columns: ReportTemplateColumnMetadata[];
}

export interface ReportTemplateMetadata {
  template_id: string;
  name: string;
  description?: string | null;
  builtin: boolean;
  sections: ReportTemplateSectionMetadata[];
}

/** One builder section and the column keys picked for it (#10914). */
export interface ReportTemplateSectionInput {
  id: string;
  columns: string[];
}

export interface ReportTemplate {
  id: string;
  name: string;
  sections: ReportTemplateSectionInput[];
  description?: string | null;
}

export interface ReportTemplateInput {
  name: string;
  sections: ReportTemplateSectionInput[];
  description?: string | null;
}

/** One portfolio point from /performance-group/{slug}/risk-return. */
export interface RiskReturnPoint {
  kind: 'group' | 'owner' | 'account';
  owner: string | null;
  account: string | null;
  /** The account's display name, on account points that have one. */
  account_name?: string | null;
  period_return: number | null;
  annualised_return: number | null;
  volatility: number | null;
  /** Return annualised over trading days: the reports' Sharpe ratio basis. */
  sharpe_annual_return?: number | null;
}

export interface GroupRiskReturn {
  group: string;
  days: number;
  start: string;
  end: string;
  points: RiskReturnPoint[];
  missing_members: string[];
  /** Configured annual risk-free rate (0.04 = 4%) the Sharpe line starts from. */
  risk_free_rate?: number | null;
}

export interface BenchmarkRiskReturn {
  ticker: string;
  days: number;
  start: string;
  end: string;
  /** Instrument name and sector from the catalogue; null for an index. */
  name?: string | null;
  sector?: string | null;
  period_return: number | null;
  annualised_return: number | null;
  volatility: number | null;
  /** Return annualised over trading days: the reports' Sharpe ratio basis. */
  sharpe_annual_return?: number | null;
}

/** Return/volatility of a strategy priced on stand-in funds per asset class. */
export interface StrategyRiskReturn {
  id: string;
  name: string;
  builtin: boolean;
  targets: Record<string, number>;
  days: number;
  start: string;
  end: string;
  /** Sleeve -> stand-in ticker used for it; cash has none. */
  series: Record<string, string>;
  /** Sleeves with no stand-in covering the window; figures are null then. */
  missing: string[];
  /** "total" or "price" (some stand-in has no stored dividends); null when missing. */
  return_basis: string | null;
  /** Annual rate cash earns: the configured risk-free rate. */
  cash_rate: number;
  period_return: number | null;
  annualised_return: number | null;
  volatility: number | null;
  sharpe_annual_return?: number | null;
}

/** An owner-chosen cash phasing schedule (#10480). Amounts are pence. */
export interface CashDeploymentScheduleInput {
  account: string;
  total_amount_minor: number;
  tranches: number;
  cadence: 'weekly' | 'monthly' | 'quarterly';
  start_date: string;
  target_source: 'plan' | 'policy';
  status: 'active' | 'paused' | 'completed' | 'cancelled';
}

export interface CashDeploymentSchedule extends CashDeploymentScheduleInput {
  id: string;
  created: string;
}

export interface CashDeploymentTrancheRow {
  index: number;
  due_date: string;
  window_end: string;
  amount_minor: number;
  invested_minor: number;
  status: 'upcoming' | 'due' | 'done' | 'partly_done' | 'skipped';
  overdue: boolean;
}

export interface CashDeploymentProgress {
  as_of: string;
  tranches: CashDeploymentTrancheRow[];
  total_amount_minor: number;
  deployed_minor: number;
  remaining_minor: number;
  planned_to_date_minor: number;
  planned_remaining_minor: number;
  overdue_count: number;
  interest_minor: number;
  current: CashDeploymentTrancheRow | null;
  summary: string;
}

/** One line of a tranche's draft order list; the vehicle comes only from the owner's plan. */
export interface CashDeploymentOrder {
  asset_class: string;
  ticker: string | null;
  vehicle_note: string | null;
  amount_minor: number;
  price_gbp: number | null;
  indicative_units: number | null;
}

export interface CashDeploymentTranche {
  index: number;
  due_date: string;
  amount_minor: number;
  label: string;
  orders: CashDeploymentOrder[];
  keep_as_cash_minor: number;
  /**
   * How the tranche was sized (#10507): from cash already in the account
   * ("held_cash"), or as new money paid in because that cash falls short
   * ("new_money"). Absent from older responses.
   */
  cash_basis?: 'held_cash' | 'new_money';
}

export interface CashDeploymentEntry {
  schedule: CashDeploymentSchedule;
  progress: CashDeploymentProgress | null;
  tranche: CashDeploymentTranche | null;
  error: string | null;
}

/** A read-only cash deployment bot run for one owner. */
export interface CashDeploymentRun {
  bot: string;
  owner: string;
  as_of: string;
  status: 'ok' | 'partial' | 'skipped';
  summary: string;
  schedules: CashDeploymentEntry[];
  warnings: string[];
}

/**
 * Pure domain mapping for Plot mode (the gamified skin).
 *
 * Everything in here is deliberately free of React and network access so the
 * "does a year in the ground make this a flowering crop?" rules can be unit
 * tested on their own. Screens call `buildPlotSnapshot` once and render the
 * result; no game state is invented here — every number traces back to a real
 * portfolio, trail or allowance figure from the API.
 */

import { baseAccountType } from '../utils/accountTypes';
import type { Account, GroupPortfolio, Holding, Portfolio } from '../types';
import { isCostBasisUnreliable } from '../lib/costBasis';
import { isCashInstrument } from '../lib/instruments';
import { pricingFreshness } from '../lib/pricingFreshness';
import i18n from '../i18n';

/**
 * A crop's growth stage is its *maturity*: how long the holding has been in
 * the ground (`days_held`). Like a real plant it only ever moves forward
 * while the holding is kept — a crop that has been held for a year is never
 * "Sown" again, whatever its price does (#7200). How well the crop is doing
 * is a separate, two-way axis: see `CropCondition`.
 */
export type GrowthStage =
  | 'unknown'
  | 'seed'
  | 'sprout'
  | 'leafing'
  | 'budding'
  | 'flowering'
  | 'fruiting'
  | 'established';

export interface GrowthStageMeta {
  id: GrowthStage;
  label: string;
  icon: string;
}

/**
 * Stage meta with a lazily translated label, so a language switch is picked
 * up without rebuilding the (module-level) stage table.
 */
function stageMeta(id: GrowthStage, icon: string): GrowthStageMeta {
  return {
    id,
    get label() {
      return i18n.t(`plot.stage.${id}`);
    },
    icon,
  };
}

/**
 * Ordered youngest → oldest so progress bars and sorts can use the index.
 * "Age unknown" leads: it is the least we can claim about a crop, not a
 * claim that it was just planted.
 */
export const GROWTH_STAGES: readonly GrowthStageMeta[] = [
  stageMeta('unknown', '❔'),
  stageMeta('seed', '🌰'),
  stageMeta('sprout', '🌱'),
  stageMeta('leafing', '🍃'),
  stageMeta('budding', '🌿'),
  stageMeta('flowering', '🌸'),
  stageMeta('fruiting', '🍅'),
  stageMeta('established', '🌳'),
];

const STAGE_BY_ID = new Map(GROWTH_STAGES.map((stage) => [stage.id, stage]));

/**
 * Minimum `days_held` for each stage, oldest first. The first band (under
 * 30 days) matches the default minimum holding period, so a "Sown" crop is
 * one that has only just gone in; after that the bands stretch out the way a
 * plant's do.
 */
const STAGE_MIN_DAYS: readonly (readonly [GrowthStage, number])[] = [
  ['established', 1825],
  ['fruiting', 730],
  ['flowering', 365],
  ['budding', 180],
  ['leafing', 90],
  ['sprout', 30],
  ['seed', 0],
];

/**
 * The crop detail screen's "Hardiness" trait level (0–5) for a growth stage.
 *
 * Derived from the stage rather than from a separate rule (it used to be
 * "5/5 once out of the propagator"), so a crop's stage chip and its
 * Hardiness level can never contradict each other (#7200). Null when the
 * holding's age is unknown — no level is better than a made-up one.
 */
const STAGE_LEVELS: Record<GrowthStage, number | null> = {
  unknown: null,
  seed: 0,
  sprout: 1,
  leafing: 1,
  budding: 2,
  flowering: 3,
  fruiting: 4,
  established: 5,
};

export function growthLevelFor(stage: GrowthStage): number | null {
  return STAGE_LEVELS[stage] ?? null;
}

/**
 * The crop detail screen's "Yield" trait level (0–5) for a trailing income
 * yield %. Bands are spaced for typical UK income: ~1% for a global tracker,
 * 3–5% for an equity-income fund or gilt, 6%+ for a high-yield holding.
 */
export function yieldLevelFor(yieldPct: number): number {
  if (!Number.isFinite(yieldPct) || yieldPct <= 0) return 0;
  if (yieldPct < 1) return 1;
  if (yieldPct < 2) return 2;
  if (yieldPct < 4) return 3;
  if (yieldPct < 6) return 4;
  return 5;
}

export function growthStageMeta(stage: GrowthStage): GrowthStageMeta {
  // STAGE_BY_ID covers the whole union, but a defensive fallback keeps a
  // malformed persisted value from crashing a render.
  return STAGE_BY_ID.get(stage) ?? GROWTH_STAGES[0];
}

/**
 * How long a holding has been held decides how far the crop has grown
 * (#7200). Monotonic by construction: `days_held` only rises while the
 * holding is kept, so a crop never un-grows. `days_held` is null for cash
 * and for holdings whose acquisition date the backend doesn't know (#7220);
 * those are "Age unknown" rather than being passed off as freshly sown.
 */
export function growthStageFor(
  daysHeld: number | null | undefined
): GrowthStage {
  if (typeof daysHeld !== 'number' || !Number.isFinite(daysHeld)) {
    return 'unknown';
  }
  const days = Math.max(0, daysHeld);
  return STAGE_MIN_DAYS.find(([, min]) => days >= min)?.[0] ?? 'seed';
}

/**
 * A crop's *condition*: how well it is doing, from its total gain since
 * purchase. Unlike the growth stage this is allowed to get better and worse,
 * the way a gardener sees a plant thrive or wilt without it getting any
 * younger (#7200).
 */
export type CropCondition =
  'unknown' | 'wilting' | 'struggling' | 'healthy' | 'thriving';

export interface CropConditionMeta {
  id: CropCondition;
  label: string;
  /** Hex accent for the crop's glyph, card aura and chips. */
  accent: string;
}

function conditionMeta(id: CropCondition, accent: string): CropConditionMeta {
  return {
    id,
    get label() {
      return i18n.t(`plot.condition.${id}`);
    },
    accent,
  };
}

/** Ordered worst → best, with "unknown" (no reliable gain) first. */
export const CROP_CONDITIONS: readonly CropConditionMeta[] = [
  conditionMeta('unknown', '#9aa5b1'),
  conditionMeta('wilting', '#e2643f'),
  conditionMeta('struggling', '#e8a04a'),
  conditionMeta('healthy', '#63d19e'),
  conditionMeta('thriving', '#f2c14e'),
];

const CONDITION_BY_ID = new Map(
  CROP_CONDITIONS.map((condition) => [condition.id, condition])
);

export function cropConditionMeta(condition: CropCondition): CropConditionMeta {
  return CONDITION_BY_ID.get(condition) ?? CROP_CONDITIONS[0];
}

/**
 * Total gain % → condition. A null gain (unknown cost basis, #8471) is an
 * unknown condition, never a confident "healthy".
 */
export function cropConditionFor(
  gainPct: number | null | undefined
): CropCondition {
  if (typeof gainPct !== 'number' || !Number.isFinite(gainPct)) {
    return 'unknown';
  }
  if (gainPct <= -20) return 'wilting';
  if (gainPct < 0) return 'struggling';
  if (gainPct < 20) return 'healthy';
  return 'thriving';
}

const CONDITION_LEVELS: Record<CropCondition, number | null> = {
  unknown: null,
  wilting: 1,
  struggling: 2,
  healthy: 3,
  thriving: 4,
};

/** Number of condition levels, for the detail screen's "Level N/max". */
export const CONDITION_LEVEL_MAX = 4;

/** The crop detail screen's condition level (1–4), or null when unknown. */
export function conditionLevelFor(condition: CropCondition): number | null {
  return CONDITION_LEVELS[condition] ?? null;
}

/**
 * A crop's share of plot value as a compact percentage ("20%", "3.4%",
 * "<0.1%"). Position size used to be a 1–7 star rating, which every
 * amateur reads as a quality score (#7197); it is now shown as what it is.
 */
export function formatShare(shareOfPlot: number): string {
  const pct = Number.isFinite(shareOfPlot) ? Math.max(0, shareOfPlot) * 100 : 0;
  if (pct === 0) return '0%';
  if (pct < 0.1) return '<0.1%';
  return `${pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)}%`;
}

/**
 * Vigour (0–100) is a *freshness and momentum* read, not a performance one:
 * today's move mapped from ±5% onto the full bar, with a penalty when the
 * price feed is stale so neglected crops visibly droop.
 *
 * This intentionally reads `is_stale` directly rather than going through
 * `freshnessFor`'s fresh/stale/unknown split (#7186): SUNLIGHT's job is to
 * report data *confidence* to the user, so it must not count an unflagged
 * holding as fresh. Vigour is a per-crop momentum flourish, not a
 * confidence signal, and most deployments simply never send `is_stale` for
 * every holding — penalising "no flag sent" the same as "confirmed stale"
 * would droop every crop's Vigour on exactly the data shape #7186 says
 * must not be treated as bad news. So: a *confirmed* stale price still
 * penalises Vigour; an absent flag does not.
 */
export function vigourFor(
  holding: Pick<Holding, 'day_change_gbp' | 'market_value_gbp' | 'is_stale'>
): number {
  const value = holding.market_value_gbp ?? 0;
  const dayChange = holding.day_change_gbp ?? 0;
  const dayPct = value > 0 ? (dayChange / value) * 100 : 0;
  const momentum = 50 + (dayPct / 5) * 50;
  const penalty = holding.is_stale ? 30 : 0;
  return Math.round(clamp(momentum - penalty, 0, 100));
}

/**
 * True only when the backend actually sent an intraday move for this
 * holding. `day_change_gbp: null`/`undefined` means "no move recorded",
 * which is a different fact from a genuine `0.0` flat day — the live
 * `/portfolio/alex` payload sends `0.0` for every holding, so a bare
 * `?? 0` would silently turn "we don't know" into "flat" and make every
 * crop's Vigour identical (#vigour-constant).
 */
export function hasIntradayMove(
  holding: Pick<Holding, 'day_change_gbp'>
): boolean {
  return (
    holding.day_change_gbp !== null && holding.day_change_gbp !== undefined
  );
}

/**
 * True when at least two crops carry a real intraday move, i.e. the Vigour
 * sort can actually reorder the roster. When every crop is flat (or has no
 * move at all) the sort is a no-op and the roster hides the button rather
 * than offering a control that does nothing.
 */
export function hasVigourSpread(crops: readonly Pick<Crop, 'hasMove'>[]): boolean {
  return crops.filter((crop) => crop.hasMove).length >= 2;
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export interface GrowerLevel {
  level: number;
  /** XP earned since this level started. */
  xpIntoLevel: number;
  /** XP required to move from this level to the next. */
  xpForLevel: number;
  xpTotal: number;
  /** 0–100, for the HUD ring and bar. */
  pct: number;
}

/**
 * Cumulative XP needed to *reach* level L is `25 * L * (L - 1)`:
 * L1 at 0 XP, L2 at 50, L3 at 150, L4 at 300 — quick early levels that
 * stretch out, which is what makes a daily-chore loop feel rewarding.
 */
export function xpThresholdForLevel(level: number): number {
  const safe = Math.max(1, Math.floor(level));
  return 25 * safe * (safe - 1);
}

/** Highest level fully paid for by `xp`, plus progress into the next one. */
export function levelFromXp(xp: number | null | undefined): GrowerLevel {
  const total = Number.isFinite(xp) ? Math.max(0, Math.floor(xp as number)) : 0;
  let level = 1;
  // The curve is quadratic, so this loop is O(sqrt(xp)); the cap keeps a
  // corrupt XP value from spinning here.
  while (level < 999 && xpThresholdForLevel(level + 1) <= total) {
    level += 1;
  }
  const base = xpThresholdForLevel(level);
  const next = xpThresholdForLevel(level + 1);
  const xpForLevel = next - base;
  const xpIntoLevel = total - base;
  return {
    level,
    xpIntoLevel,
    xpForLevel,
    xpTotal: total,
    pct: xpForLevel > 0 ? clamp((xpIntoLevel / xpForLevel) * 100, 0, 100) : 0,
  };
}

/** Flavour title shown next to the level, so progress reads as a rank. */
export function growerRank(level: number): string {
  if (level >= 40) return i18n.t('plot.rank.headGardener');
  if (level >= 25) return i18n.t('plot.rank.masterGrower');
  if (level >= 15) return i18n.t('plot.rank.plotholder');
  if (level >= 8) return i18n.t('plot.rank.seasonedDigger');
  if (level >= 4) return i18n.t('plot.rank.weekendGrower');
  return i18n.t('plot.rank.seedlingSower');
}

/**
 * How confident we are in a crop's price freshness.
 *
 * `is_stale` is only sometimes sent by the backend; when it's absent, the
 * honest answer is "we don't know" rather than defaulting to "fresh" (#7186).
 */
export type PriceFreshness = 'fresh' | 'stale' | 'unknown';

export interface Crop {
  /**
   * Unique per holding row, not per ticker: the same instrument legitimately
   * appears in several beds AND several times within one bed (the repo's own
   * demo accounts hold VWRL.L twice in a single ISA). Keying React lists or
   * detail routes on `ticker` alone collides on that data.
   */
  id: string;
  ticker: string;
  name: string;
  bedId: string;
  bedName: string;
  units: number;
  valueGbp: number;
  costGbp: number;
  /** Null when the cost basis is unknown, so the gain is too (#8471). */
  gainGbp: number | null;
  gainPct: number | null;
  /**
   * Trailing 12-month income yield %, from dividends/interest actually
   * received (#7019). Null when the backend has no recent income on record,
   * which is "unknown", not a 0% yield.
   */
  yieldPct: number | null;
  dayChangePct: number;
  /** Maturity, from `days_held` — only ever moves forward (#7200). */
  stage: GrowthStage;
  /** How it is doing, from `gainPct` — can improve or decline (#7200). */
  condition: CropCondition;
  vigour: number;
  /** Share of total plot value, 0–1. */
  share: number;
  sector: string;
  region: string;
  instrumentType: string;
  /** True only for a *confirmed* stale price (`freshness === 'stale'`). */
  stale: boolean;
  /**
   * True when the backend sent a real intraday move for this holding.
   * False means "no move recorded today" — distinct from a genuine flat
   * day, and the signal the roster uses to decide whether the Vigour sort
   * can do anything (#vigour-constant).
   */
  hasMove: boolean;
  /** Fresh / stale / unknown — see `PriceFreshness`. Feeds the SUNLIGHT meter. */
  freshness: PriceFreshness;
  lastPriceDate: string | null;
  /** Days held, when the API knows — drives the "ready to lift" hint. */
  daysHeld: number | null;
  /** Null when the acquisition date is unknown (#7220) -- eligibility
   * genuinely can't be determined, distinct from a confirmed "not eligible". */
  sellEligible: boolean | null;
  /**
   * Why `sellEligible` is false, when the API says (#10812). Null for a
   * sellable/unknown crop and for payloads that predate the field.
   */
  sellBlockReason: SellBlockReason | null;
  /** Days until the minimum holding period is served, when the API knows. */
  daysUntilEligible: number | null;
  nextEligibleSellDate: string | null;
}

/** Why the backend reports a holding as not sellable (#10812). */
export type SellBlockReason = 'hold_period' | 'needs_approval';

/**
 * Narrow the API's free-form reason. An unrecognised reason maps to null on
 * purpose: `isStillInPropagator` then treats the crop like an older payload
 * (still in the propagator), the safe default for a blocker we can't name.
 */
function sellBlockReasonFor(
  raw: string | null | undefined
): SellBlockReason | null {
  return raw === 'hold_period' || raw === 'needs_approval' ? raw : null;
}

/** Account types get a bed identity so the roster can be grouped visually. */
const BED_ICONS: Record<string, string> = {
  isa: '🌻',
  'stocks-isa': '🌻',
  sipp: '🌳',
  pension: '🌳',
  gia: '🥕',
  general: '🥕',
  ltd: '🏡',
  jisa: '🌷',
  lisa: '🪴',
  cash: '🪣',
  savings: '🪣',
};

export function bedIconFor(accountType: string): string {
  return BED_ICONS[baseAccountType(accountType)] ?? '🌱';
}

/** "stocks-isa" → "Stocks Isa"; used as the bed's display name. */
export function bedNameFor(accountType: string): string {
  const cleaned = accountType.replace(/[-_]+/g, ' ').trim();
  if (!cleaned) return i18n.t('plot.model.unnamedBed');
  return cleaned
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export interface Bed {
  id: string;
  name: string;
  /** Raw account type ("isa", "sipp"…), for explaining the tax wrapper. */
  accountType: string;
  icon: string;
  owner: string | null;
  valueGbp: number;
  /** Non-cash holdings only: cash is unplanted resource, not a crop (#7201). */
  cropCount: number;
  currency: string;
  lastUpdated: string | null;
}

export function bedFromAccount(account: Account, index: number): Bed {
  const type = account.account_type ?? `bed-${index}`;
  return {
    // Owner is part of the id because a group portfolio can hold the same
    // account type for several people.
    id: `${account.owner ?? 'plot'}:${type}`,
    name: account.display_name?.trim() || bedNameFor(type),
    accountType: type,
    icon: bedIconFor(type),
    owner: account.owner ?? null,
    valueGbp: account.value_estimate_gbp ?? 0,
    cropCount: (account.holdings ?? []).filter((holding) => !isCash(holding))
      .length,
    currency: account.currency ?? 'GBP',
    lastUpdated: account.last_updated ?? null,
  };
}

/**
 * Fold a `/portfolio-group/{slug}` response into the per-owner `Portfolio`
 * shape the snapshot builder takes (#7190). The backend has already merged
 * every member's accounts (each tagged with its `owner`) and summed the plot
 * value, so this only renames fields: nothing is re-aggregated here except the
 * trade counts, which the group payload reports per member.
 *
 * `owner` is left empty on purpose: a group plot has no single grower.
 */
export function plotPortfolioFromGroup(group: GroupPortfolio): Portfolio {
  const members = group.members_summary ?? [];
  const sumTrades = (key: 'trades_this_month' | 'trades_remaining') =>
    members.length > 0
      ? members.reduce((sum, member) => sum + (member[key] ?? 0), 0)
      : (group[key] ?? 0);
  return {
    owner: '',
    as_of: group.as_of,
    trades_this_month: sumTrades('trades_this_month'),
    trades_remaining: sumTrades('trades_remaining'),
    total_value_estimate_gbp: group.total_value_estimate_gbp,
    total_value_estimate_currency: group.total_value_estimate_currency,
    accounts: group.accounts,
  };
}

/** One grower's beds, for the Beds panel in group mode (#7190). */
export interface GrowerBeds {
  /** Owner slug; null for beds the API did not tag with an owner. */
  owner: string | null;
  beds: Bed[];
  valueGbp: number;
}

/**
 * Beds grouped by grower, in first-seen order, so a group plot shows each
 * person's beds together. A single-owner plot yields one entry.
 */
export function bedsByGrower(beds: readonly Bed[]): GrowerBeds[] {
  const groups = new Map<string | null, GrowerBeds>();
  for (const bed of beds) {
    const entry = groups.get(bed.owner) ?? {
      owner: bed.owner,
      beds: [],
      valueGbp: 0,
    };
    entry.beds.push(bed);
    entry.valueGbp += bed.valueGbp;
    groups.set(bed.owner, entry);
  }
  return [...groups.values()];
}

/**
 * Cash is the resource a grower plants with, not something planted (#7201).
 * Uses the same helper as the classic PortfolioSummary so both skins agree
 * on what counts as cash: `instrument_type` first, so a deployment that
 * reports cash with a populated sector is still caught.
 */
function isCash(holding: Pick<Holding, 'instrument_type' | 'ticker'>): boolean {
  return isCashInstrument(holding);
}

/**
 * Fresh / stale / unknown for one holding's price.
 *
 * `is_stale` is the backend's own verdict and wins whenever it's present
 * (`true` or `false`). When it's absent altogether, we deliberately do NOT
 * fall back to comparing `last_price_date` against today: legitimate
 * end-of-day pricing is routinely a day "behind" without being stale, and
 * guessing wrong in that direction reproduces the exact failure #7186 warns
 * against — a deployment with perfectly good data permanently drooping the
 * SUNLIGHT meter. With no flag to go on, "unknown" is the only honest
 * answer, whether or not a `last_price_date` happens to be present.
 */
function freshnessFor(holding: Pick<Holding, 'is_stale'>): PriceFreshness {
  if (typeof holding.is_stale === 'boolean') {
    return holding.is_stale ? 'stale' : 'fresh';
  }
  return 'unknown';
}

function cropFromHolding(
  holding: Holding,
  bed: Bed,
  plotValue: number,
  bedIndex: number,
  holdingIndex: number
): Crop {
  const valueGbp = holding.market_value_gbp ?? 0;
  const costGbp =
    holding.effective_cost_basis_gbp ?? holding.cost_basis_gbp ?? 0;
  // A guessed (#7220) or implausible booked (#8472) cost, or no positive cost
  // means the gain is unknown: keep it null rather than 0% or a gain equal to
  // the whole market value (#8471).
  const costUnknown = isCostBasisUnreliable(holding.cost_basis_source);
  const gainGbp = costUnknown
    ? null
    : (holding.gain_gbp ?? (costGbp > 0 ? valueGbp - costGbp : null));
  const gainPct = costUnknown
    ? null
    : (holding.gain_pct ??
      (costGbp > 0 && gainGbp !== null ? (gainGbp / costGbp) * 100 : null));
  const share = plotValue > 0 ? valueGbp / plotValue : 0;
  const dayChangeGbp = holding.day_change_gbp ?? 0;
  const freshness = freshnessFor(holding);
  return {
    id: `${bedIndex}-${holdingIndex}-${holding.ticker}`,
    ticker: holding.ticker,
    name: holding.name || holding.ticker,
    bedId: bed.id,
    bedName: bed.name,
    units: holding.units ?? 0,
    valueGbp,
    costGbp,
    gainGbp,
    gainPct,
    yieldPct: Number.isFinite(holding.yield_pct)
      ? (holding.yield_pct as number)
      : null,
    dayChangePct: valueGbp > 0 ? (dayChangeGbp / valueGbp) * 100 : 0,
    stage: growthStageFor(holding.days_held),
    condition: cropConditionFor(gainPct),
    vigour: vigourFor(holding),
    share,
    sector: holding.sector || 'Unclassified',
    region: holding.region || 'Unknown',
    instrumentType: holding.instrument_type || 'Unknown',
    stale: freshness === 'stale',
    hasMove: hasIntradayMove(holding),
    freshness,
    lastPriceDate: holding.last_price_date ?? null,
    daysHeld: holding.days_held ?? null,
    // #7220 review follow-up: previously `!== false`, which coerced
    // sell_eligible: null (unknown) into `true`. Passing the tri-state
    // through as-is keeps "unknown" distinct from a confirmed "eligible".
    sellEligible: holding.sell_eligible ?? null,
    sellBlockReason: sellBlockReasonFor(holding.sell_block_reason),
    daysUntilEligible: holding.days_until_eligible ?? null,
    nextEligibleSellDate: holding.next_eligible_sell_date ?? null,
  };
}

export interface PlotResource {
  id: string;
  label: string;
  icon: string;
  current: number;
  max: number;
  /**
   * "current / max" already formatted for its unit — counts stay bare,
   * money goes through formatGbp, so the feed bar reads "£15.8k / £20.0k"
   * rather than "15800 / 20000".
   */
  display: string;
  /** 0–100 for the meter. */
  pct: number;
  /** Plain-English explanation of what the bar actually measures. */
  hint: string;
}

export type AllowanceMap = Record<
  string,
  { used: number; limit: number; remaining: number }
>;

/**
 * The HUD meters, each backed by a real figure:
 * water = trades left this month, feed = tax-allowance headroom,
 * sunlight = share of crops priced today (data freshness).
 *
 * FEED is omitted when the allowances fetch failed (e.g. the 402 billing
 * gate on a deployment without the pro package): a £0.00 / £0.00 bar would
 * read as "all your feed is used up", the opposite of the truth (#7195).
 */
export function resourcesFromPlot(
  portfolio: Pick<Portfolio, 'trades_this_month' | 'trades_remaining'> | null,
  crops: readonly Crop[],
  allowances: AllowanceMap | null,
  allowancesUnavailable = false
): PlotResource[] {
  const tradesUsed = portfolio?.trades_this_month ?? 0;
  const tradesLeft = portfolio?.trades_remaining ?? 0;
  const tradesCap = tradesUsed + tradesLeft;

  const allowanceRows = Object.values(allowances ?? {});
  const allowanceLimit = allowanceRows.reduce(
    (sum, row) => sum + (row.limit ?? 0),
    0
  );
  const allowanceLeft = allowanceRows.reduce(
    (sum, row) => sum + (row.remaining ?? 0),
    0
  );

  const fresh = crops.filter((crop) => crop.freshness === 'fresh').length;
  const stale = crops.filter((crop) => crop.freshness === 'stale').length;
  const unknown = crops.filter((crop) => crop.freshness === 'unknown').length;

  const resources: PlotResource[] = [
    {
      id: 'water',
      label: i18n.t('plot.model.water'),
      icon: '💧',
      current: tradesLeft,
      max: tradesCap,
      display: `${tradesLeft} / ${tradesCap}`,
      pct: tradesCap > 0 ? clamp((tradesLeft / tradesCap) * 100, 0, 100) : 0,
      hint: i18n.t('plot.model.waterHint', { left: tradesLeft, cap: tradesCap }),
    },
    {
      id: 'feed',
      label: i18n.t('plot.model.feed'),
      icon: '🌿',
      current: Math.round(allowanceLeft),
      max: Math.round(allowanceLimit),
      display: `${formatGbp(allowanceLeft)} / ${formatGbp(allowanceLimit)}`,
      pct:
        allowanceLimit > 0
          ? clamp((allowanceLeft / allowanceLimit) * 100, 0, 100)
          : 0,
      hint:
        allowanceLimit > 0
          ? i18n.t('plot.model.feedHint', { amount: formatGbp(allowanceLeft) })
          : i18n.t('plot.model.feedNoData'),
    },
    {
      id: 'sun',
      label: i18n.t('plot.model.sunlight'),
      icon: '☀️',
      current: fresh,
      max: crops.length,
      display: `${fresh} / ${crops.length}`,
      // Only a *confirmed* fresh price fills the meter — unknown freshness
      // is not fresh, so it does not inflate the bar (#7186). A deployment
      // that never sends `is_stale` now shows an honest 0%, not 100%.
      pct: crops.length > 0 ? clamp((fresh / crops.length) * 100, 0, 100) : 0,
      hint: sunlightHint(fresh, stale, unknown, crops.length),
    },
  ];
  return allowancesUnavailable
    ? resources.filter((resource) => resource.id !== 'feed')
    : resources;
}

/**
 * SUNLIGHT's caption. When every crop's freshness is confirmed one way or
 * the other, this reads the way it always has ("N of M crops priced from
 * fresh data"). As soon as any crop's freshness is unverifiable, the
 * caption switches to a three-way breakdown so "unknown" can't hide inside
 * a number that reads like "stale" or "fresh" (#7186).
 */
function sunlightHint(
  fresh: number,
  stale: number,
  unknown: number,
  total: number
): string {
  if (unknown === 0) {
    return i18n.t('plot.model.sunAllFresh', { fresh, total });
  }
  const parts = [i18n.t('plot.model.sunFresh', { count: fresh })];
  if (stale > 0) parts.push(i18n.t('plot.model.sunStale', { count: stale }));
  parts.push(i18n.t('plot.model.sunUnknown', { count: unknown }));
  return i18n.t('plot.model.sunBreakdown', {
    parts: parts.join(', '),
    total,
  });
}

export interface PlotSnapshot {
  owner: string;
  asOf: string;
  plotValueGbp: number;
  totalGainGbp: number;
  dayChangeGbp: number;
  beds: Bed[];
  /** Every non-cash holding; cash is held back in `cashGbp` (#7201). */
  crops: Crop[];
  /**
   * Cash across every bed — "ready to sow". Still part of `plotValueGbp`,
   * but never a crop, so it stays out of stage counts, shares, the crop
   * count milestone and the SUNLIGHT denominator.
   */
  cashGbp: number;
  resources: PlotResource[];
  grower: GrowerLevel;
  rank: string;
  streak: number;
}

export interface BuildSnapshotInput {
  portfolio: Portfolio | null;
  xp?: number | null;
  streak?: number | null;
  allowances?: AllowanceMap | null;
  /** True when the allowances fetch failed (HTTP error), not merely empty. */
  allowancesUnavailable?: boolean;
}

/** Fold a real portfolio (plus XP/allowance context) into the game view. */
export function buildPlotSnapshot({
  portfolio,
  xp = 0,
  streak = 0,
  allowances = null,
  allowancesUnavailable = false,
}: BuildSnapshotInput): PlotSnapshot {
  const accounts = portfolio?.accounts ?? [];
  const beds = accounts.map(bedFromAccount);
  const plotValue =
    portfolio?.total_value_estimate_gbp ??
    beds.reduce((sum, bed) => sum + bed.valueGbp, 0);

  const crops: Crop[] = [];
  let cashGbp = 0;
  accounts.forEach((account, bedIndex) => {
    const bed = beds[bedIndex];
    (account.holdings ?? []).forEach((holding, holdingIndex) => {
      if (isCash(holding)) {
        cashGbp += holding.market_value_gbp ?? 0;
        return;
      }
      crops.push(
        cropFromHolding(holding, bed, plotValue, bedIndex, holdingIndex)
      );
    });
  });
  crops.sort((left, right) => right.valueGbp - left.valueGbp);

  const totalGainGbp = crops.reduce(
    (sum, crop) => sum + (crop.gainGbp ?? 0),
    0
  );
  const dayChangeGbp = crops.reduce(
    (sum, crop) => sum + (crop.valueGbp * crop.dayChangePct) / 100,
    0
  );
  const grower = levelFromXp(xp ?? 0);

  return {
    owner: portfolio?.owner ?? '',
    asOf: portfolio?.as_of ?? '',
    plotValueGbp: plotValue,
    totalGainGbp,
    dayChangeGbp,
    beds,
    crops,
    cashGbp,
    resources: resourcesFromPlot(portfolio, crops, allowances, allowancesUnavailable),
    grower,
    rank: growerRank(grower.level),
    streak: streak ?? 0,
  };
}

/**
 * A defensible reason a crop needs attention, or null when nothing is
 * actually wrong with it. Ordered most-actionable first: a compliance block
 * ("you cannot sell this") beats a stale price ("you cannot trust this
 * number") beats a loss ("this is down"). The label is only ever shown when
 * one of these is true, so "Needs attention" never lands on a crop that is
 * merely last in a sorted list.
 */
export interface AttentionReason {
  /** Short label rendered on the champion card, e.g. "down 9.5%". */
  label: string;
  /** Machine-readable kind, for tests and future styling. */
  kind: 'not-sellable' | 'stale-price' | 'loss';
}

/**
 * Absolute loss threshold (percent) below which a crop is considered to
 * genuinely need attention. A crop that is merely the *least* up on a green
 * plot is not a problem, so this is a real loss, not a ranking artefact.
 */
export const ATTENTION_LOSS_THRESHOLD_PCT = -5;

export function attentionReasonFor(crop: Crop): AttentionReason | null {
  if (crop.sellEligible === false) {
    return { label: i18n.t('plot.model.notSellable'), kind: 'not-sellable' };
  }
  if (crop.freshness === 'stale') {
    return { label: i18n.t('plot.model.priceStale'), kind: 'stale-price' };
  }
  if (crop.gainPct !== null && crop.gainPct <= ATTENTION_LOSS_THRESHOLD_PCT) {
    return {
      label: i18n.t('plot.model.down', {
        pct: Math.abs(crop.gainPct).toFixed(1),
      }),
      kind: 'loss',
    };
  }
  return null;
}

/**
 * A plot-wide problem that is not any one crop's fault (#8313): the
 * portfolio's own pricing date is older than the last expected market close,
 * so every gain/loss figure on the hub is built on old prices.
 */
export interface PortfolioAttentionReason {
  /** Short label for the stage panel, e.g. "Prices are 16 days old". */
  label: string;
  kind: 'portfolio-stale';
  ageDays: number;
}

/**
 * The portfolio-level attention reason, or null when the plot's `asOf` date
 * is fresh (or missing/unparseable). Uses the same market-calendar rule as
 * the classic dashboard (#7820), so the two skins agree on what "stale" means.
 *
 * Precedence: this is independent of `neediestCrop` and is never overridden
 * by a crop-level reason — the hub shows it alongside whichever crop (if any)
 * needs attention, and the healthy-plot state only when neither applies.
 */
export function portfolioAttentionReason(
  asOf: string,
  today: string
): PortfolioAttentionReason | null {
  if (!asOf) return null;
  const freshness = pricingFreshness(asOf, today);
  if (!freshness.stale) return null;
  return {
    label: i18n.t('group.pricingStale', { count: freshness.ageDays }),
    kind: 'portfolio-stale',
    ageDays: freshness.ageDays,
  };
}

/**
 * Sort comparator: highest gain % first, with unknown gains (#8471) last
 * rather than ranked as a 0% break-even.
 */
export function compareGainPctDesc(
  left: Pick<Crop, 'gainPct'>,
  right: Pick<Crop, 'gainPct'>
): number {
  if (left.gainPct === null || right.gainPct === null) {
    return (left.gainPct === null ? 1 : 0) - (right.gainPct === null ? 1 : 0);
  }
  return right.gainPct - left.gainPct;
}

/**
 * The crop that most deserves the "Needs attention" slot, or undefined when
 * the whole plot is healthy. Picks the worst offender by the same priority
 * `attentionReasonFor` uses, so the card's stated reason always matches why
 * it was chosen.
 */
export function neediestCrop(crops: readonly Crop[]): Crop | undefined {
  const ranked = crops
    .map((crop) => ({ crop, reason: attentionReasonFor(crop) }))
    .filter(
      (entry): entry is { crop: Crop; reason: AttentionReason } =>
        entry.reason !== null
    );
  if (ranked.length === 0) return undefined;
  const priority: Record<AttentionReason['kind'], number> = {
    'not-sellable': 0,
    'stale-price': 1,
    loss: 2,
  };
  ranked.sort((left, right) => {
    const byKind = priority[left.reason.kind] - priority[right.reason.kind];
    if (byKind !== 0) return byKind;
    // Within the same kind, the worst gain wins (most negative first).
    // 'loss' crops always have a known gain. A 'not-sellable' or
    // 'stale-price' crop can have an unknown (null) gain (#8471); it ranks as
    // 0% only to break ties within its own kind, never to pick the kind.
    const byGain = (left.crop.gainPct ?? 0) - (right.crop.gainPct ?? 0);
    if (byGain !== 0) return byGain;
    // Equal gains: tie-break on ticker so the nominee depends on the crops
    // themselves, not on the order the portfolio listed them (#8316).
    return left.crop.ticker.localeCompare(right.crop.ticker);
  });
  return ranked[0].crop;
}

export interface GerminatingCrop {
  crop: Crop;
  /** 0–100 through the minimum holding period, or 0 when `indeterminate`. */
  pct: number;
  daysHeld: number;
  daysRemaining: number;
  readyOn: string | null;
  /**
   * True when the crop is in the propagator on `sell_eligible: false` alone,
   * with no positive `days_until_eligible` to measure progress against
   * (#7184). `pct`/`daysRemaining`/`readyOn` are all zeroed/nulled rather
   * than fabricated — a 100%-full bar here would read as "about to clear",
   * which is the opposite of what "not sellable" means.
   */
  indeterminate: boolean;
}

/**
 * True when the backend's countdown (`days_until_eligible`) is a real,
 * positive number of days rather than absent or already at/past zero.
 *
 * The backend doesn't always populate this field for every reason a holding
 * can be blocked from selling — `sell_eligible: false` with
 * `days_until_eligible: 0` shows up in production data (#7184). This is
 * NOT used to decide propagator *membership* (see `isStillInPropagator`) —
 * only to decide whether `germinatingCrops` has real progress/a real ready
 * date to show, versus an indeterminate "not yet liftable" tray.
 */
export function hasKnownHoldPeriodCountdown(
  crop: Pick<Crop, 'daysUntilEligible'>
): boolean {
  return crop.daysUntilEligible !== null && crop.daysUntilEligible > 0;
}

/**
 * True while a holding is still serving its minimum holding period.
 *
 * This is the single source of truth for "still in the propagator" — the
 * hub's Propagator widget and the crop detail screen's Hardiness trait both
 * read it, so they can't disagree about whether a holding has cleared its
 * hold period (see #7010).
 *
 * `sell_eligible` is authoritative in **both** directions (#7184): `false`
 * always means "still in the propagator", `true` always means "not in the
 * propagator", full stop. `days_until_eligible` is never a *reason* to be
 * (or not be) in the propagator — it only feeds `germinatingCrops`' bar and
 * ready date once membership is already decided.
 *
 * The issue that motivated this is internally inconsistent about that: its
 * "How" section describes a known, positive countdown as "an additional
 * reason to be in the propagator, not a precondition" (which reads as an
 * OR), but its own "Failure looks like" section calls exactly that
 * outcome — "the fix inverts the bug and puts freely sellable crops in the
 * propagator" — a failure. A `sell_eligible: true` holding with a stale,
 * not-yet-cleared `days_until_eligible` (e.g. the backend recalculated
 * eligibility but hasn't refreshed the countdown) is precisely a freely
 * sellable crop under an OR reading. Making `sell_eligible` authoritative
 * both ways is the only reading that satisfies the issue's own failure
 * criterion, so that's what this implements.
 *
 * `sellEligible: null` (#7220 -- an unknown acquisition date, so eligibility
 * genuinely can't be determined) is deliberately its own case, not folded
 * into either direction: only a *confirmed* `false` puts a crop in the
 * propagator. `!crop.sellEligible` would have coerced `null` to `true` and
 * flooded the propagator with every unknown-date holding -- on real data
 * that's the majority of a portfolio (#7220), not the rare confirmed-false
 * case #7184 was written for. `true` and `null` are therefore both "not
 * confirmed still growing"; the crop simply doesn't render in this tray
 * rather than making a confident claim either way.
 *
 * A crop blocked only on approval (#10812 -- `sellBlockReason:
 * 'needs_approval'`) has served its hold period, so it is not in the
 * propagator; see `isAwaitingApproval`. A `false` with no reason (an older
 * payload) stays in the propagator as before.
 */
export function isStillInPropagator(crop: Crop): boolean {
  return (
    crop.sellEligible === false && crop.sellBlockReason !== 'needs_approval'
  );
}

/**
 * True when a crop has served its minimum hold but still can't be sold
 * because the sale needs approval (#10812) -- something the user can request
 * today under Trading Rules, not a wait.
 */
export function isAwaitingApproval(crop: Crop): boolean {
  return (
    crop.sellEligible === false && crop.sellBlockReason === 'needs_approval'
  );
}

/** Crops past their hold period but awaiting approval, by ticker. */
export function awaitingApprovalCrops(crops: readonly Crop[]): Crop[] {
  return crops
    .filter(isAwaitingApproval)
    .sort((left, right) => left.ticker.localeCompare(right.ticker));
}

/**
 * Crops still inside their minimum holding period, soonest-ready first.
 *
 * This is the honest analogue of an incubator: real progress toward a real
 * unlock date the backend already computes (`days_until_eligible` /
 * `next_eligible_sell_date` from the configured `hold_days_min`), not a
 * timer invented for the skin.
 */
export function germinatingCrops(crops: readonly Crop[]): GerminatingCrop[] {
  return crops
    .filter(isStillInPropagator)
    .map((crop) => {
      // Narrowed locally (rather than cast) so `remaining` is a plain
      // number without asserting past the null check.
      const countdown = crop.daysUntilEligible;
      const known = countdown !== null && countdown > 0;
      const remaining = known ? countdown : 0;
      const held = Math.max(0, crop.daysHeld ?? 0);
      const total = held + remaining;
      return {
        crop,
        // Without a known countdown there's nothing real to measure
        // progress against — an empty bar, not a fabricated 100%.
        pct: known && total > 0 ? clamp((held / total) * 100, 0, 100) : 0,
        daysHeld: held,
        daysRemaining: remaining,
        readyOn: known ? crop.nextEligibleSellDate : null,
        indeterminate: !known,
      };
    })
    .sort((left, right) => {
      // Entries with a real countdown lead, soonest-ready first; the
      // indeterminate ones (no known wait) trail behind them.
      if (left.indeterminate !== right.indeterminate) {
        return left.indeterminate ? 1 : -1;
      }
      return left.daysRemaining - right.daysRemaining;
    });
}

/**
 * Every holding of one instrument across the plot (#7212). Crops stay keyed
 * per holding row for routing and React keys; this is the display-side
 * reconciliation, so ERNS.L in an ISA and a SIPP reads as one crop in two
 * beds rather than two unrelated crops.
 */
export interface InstrumentGroup {
  ticker: string;
  /** Every holding of this ticker, largest first. */
  crops: Crop[];
  /** Distinct beds holding it, in the order of `crops`. */
  bedNames: string[];
  /**
   * The holdings folded into one crop for display: values, cost and share
   * summed, gain recomputed from the sums. Keeps the largest holding's `id`,
   * so a link from it still routes to a real per-holding detail screen.
   */
  combined: Crop;
}

function combineCrops(crops: readonly Crop[]): Crop {
  const [lead] = crops;
  if (crops.length === 1) return lead;
  const sum = (pick: (crop: Crop) => number) =>
    crops.reduce((total, crop) => total + pick(crop), 0);
  const valueGbp = sum((crop) => crop.valueGbp);
  const costGbp = sum((crop) => crop.costGbp);
  // One unknown cost basis makes the combined gain unknown too (#8471).
  const gainGbp = crops.some((crop) => crop.gainGbp === null)
    ? null
    : sum((crop) => crop.gainGbp ?? 0);
  const gainPct =
    gainGbp !== null && costGbp > 0 ? (gainGbp / costGbp) * 100 : null;
  return {
    ...lead,
    units: sum((crop) => crop.units),
    valueGbp,
    costGbp,
    gainGbp,
    gainPct,
    // The stage stays the lead (largest) holding's: it is the crop the
    // combined card links to, so the card and its detail screen agree.
    condition: cropConditionFor(gainPct),
    share: sum((crop) => crop.share),
    dayChangePct:
      valueGbp > 0
        ? sum((crop) => crop.valueGbp * crop.dayChangePct) / valueGbp
        : 0,
    hasMove: crops.some((crop) => crop.hasMove),
  };
}

/** Crops grouped by ticker, biggest combined value first (#7212). */
export function distinctInstruments(crops: readonly Crop[]): InstrumentGroup[] {
  const byTicker = new Map<string, Crop[]>();
  for (const crop of crops) {
    const group = byTicker.get(crop.ticker);
    if (group) group.push(crop);
    else byTicker.set(crop.ticker, [crop]);
  }
  return [...byTicker.entries()]
    .map(([ticker, holdings]) => {
      const sorted = [...holdings].sort(
        (left, right) => right.valueGbp - left.valueGbp
      );
      const beds = new Map(sorted.map((crop) => [crop.bedId, crop.bedName]));
      return {
        ticker,
        crops: sorted,
        bedNames: [...beds.values()],
        combined: combineCrops(sorted),
      };
    })
    .sort((left, right) => right.combined.valueGbp - left.combined.valueGbp);
}

/**
 * Resolve a `/plot/crops/:cropId` segment to a crop.
 *
 * Matches the unique id first, then falls back to the first crop with that
 * ticker so links written before ids existed (and anything a user has
 * bookmarked) still land somewhere sensible.
 */
export function findCropByRouteId(
  crops: readonly Crop[],
  routeId: string
): Crop | undefined {
  return (
    crops.find((crop) => crop.id === routeId) ??
    crops.find((crop) => crop.ticker === routeId)
  );
}

/** Compact money for HUD chips: £1.2k, £864.1k, £5.3m. */
export function formatGbp(value: number | null | undefined): string {
  const amount = Number.isFinite(value) ? (value as number) : 0;
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount);
  if (abs >= 1_000_000) return `${sign}£${(abs / 1_000_000).toFixed(1)}m`;
  if (abs >= 1_000) return `${sign}£${(abs / 1_000).toFixed(1)}k`;
  return `${sign}£${abs.toFixed(abs < 10 ? 2 : 0)}`;
}

/**
 * Signed percentage for gain chips, always with an explicit +/-. A missing
 * value renders as "—", not a confident +0.0% (#8471).
 */
export function formatPct(value: number | null | undefined): string {
  if (!Number.isFinite(value)) return '—';
  const pct = value as number;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

/**
 * What a watchlist symbol is, as far as the seed shed is concerned (#7203).
 *
 * - `seed`: something you could buy and hold (a share, fund, ETF, crypto…),
 *   shown as a seed packet.
 * - `weather`: an index, currency pair or futures contract. You can't plant
 *   one, so it is shown as the conditions the plot is growing in, never as a
 *   packet you have "not sown yet".
 */
export type SeedKind = 'seed' | 'weather';

/** Provider `quoteType`s that are market conditions, not holdings. */
const WEATHER_QUOTE_TYPES = new Set(['INDEX', 'CURRENCY', 'FUTURE']);

/**
 * Classifies a watchlist quote. The provider's `quoteType` wins when it is
 * present; otherwise the Yahoo symbol shape decides (`^FTSE` index,
 * `USDGBP=X` FX pair, `GC=F` future). Anything unrecognised stays a seed, so
 * a real holding is never hidden in the weather.
 */
export function seedKindFor(
  symbol: string,
  quoteType?: string | null
): SeedKind {
  const type = quoteType?.trim().toUpperCase();
  if (type) return WEATHER_QUOTE_TYPES.has(type) ? 'weather' : 'seed';
  const sym = symbol.trim().toUpperCase();
  if (sym.startsWith('^') || sym.endsWith('=X') || sym.endsWith('=F')) {
    return 'weather';
  }
  return 'seed';
}

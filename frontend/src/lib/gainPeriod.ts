import { classifyMetric, RETURN_RANGE } from "./metricPlausibility";
import { dayMove, type DayMoveInput } from "./portfolioSentence";
import type { PeriodGainFields, PeriodGainUnavailableReason } from "../types";

export type GainPeriod = "1d" | "1y";

/** Why the gain card has no figure for a period; keys of `portfolioSummary.gainUnavailable`. */
export type GainUnavailableReason =
  | "noDayData"
  | "unpriced"
  | "noLedger"
  | "missingMembers"
  | "partialHistory"
  | "accountFilter"
  | "implausible"
  | "loadFailed";

export type GainFigure =
  | { status: "loading" }
  | { status: "unavailable"; reason: GainUnavailableReason }
  /**
   * `pct` is in percent units; `since` is set when the history is shorter than the period.
   * `timeWeighted` marks a `pct` that is not `gbp` over the starting value (#12016).
   */
  | { status: "ok"; gbp: number; pct: number | null; since: string | null; timeWeighted?: true };

const SERVER_REASONS: Record<PeriodGainUnavailableReason, GainUnavailableReason> = {
  no_ledger: "noLedger",
  missing_members: "missingMembers",
  partial_history: "partialHistory",
};

const unavailable = (reason: GainUnavailableReason): GainFigure => ({
  status: "unavailable",
  reason,
});

/** The 1 day figure: the one the summary sentence quotes, so they cannot disagree. */
export function dayGainFigure(input: DayMoveInput): GainFigure {
  const move = dayMove(input);
  if (move) return { status: "ok", gbp: input.totalDayChange, pct: move.pct, since: null };
  return unavailable(input.hasUnpricedHoldings ? "unpriced" : "noDayData");
}

/** One year of ledger performance: `fraction` is the return the sentence and owner table quote. */
export type YearPerformance = PeriodGainFields & { fraction: number | null };

/** The 1 year figure; `undefined` while loading and `null` when the request failed. */
export function yearGainFigure(year: YearPerformance | null | undefined): GainFigure {
  if (year === undefined) return { status: "loading" };
  if (year === null) return unavailable("loadFailed");
  const reason = year.period_gain_unavailable_reason;
  if (reason) return unavailable(SERVER_REASONS[reason]);
  const gbp = year.period_gain_gbp;
  if (typeof gbp !== "number") return unavailable("loadFailed");
  const { fraction } = year;
  if (fraction !== null && classifyMetric(fraction, RETURN_RANGE) !== "ok") {
    return unavailable("implausible");
  }
  return {
    status: "ok",
    gbp,
    pct: fraction === null ? null : fraction * 100,
    since: year.period_gain_since ?? null,
    // Owner and group returns are both chained time-weighted returns.
    timeWeighted: true,
  };
}

type GroupTwr = PeriodGainFields & { time_weighted_return: number | null; partial?: boolean };

/** The group's `/twr` response, with the return the summary sentence quotes. */
export function toGroupYear(
  result: GroupTwr | null | undefined,
): YearPerformance | null | undefined {
  if (!result) return result;
  const year = { ...result, fraction: result.time_weighted_return };
  // The sentence leaves out a partial group's year, so the card must too.
  return result.partial ? { ...year, period_gain_unavailable_reason: "missing_members" } : year;
}

/** An owner's `/total-return` response; its `total_return_pct` is already a fraction. */
export function toOwnerYear(
  result: (PeriodGainFields & { total_return_pct: number | null }) | null | undefined,
): YearPerformance | null | undefined {
  return result && { ...result, fraction: result.total_return_pct };
}

/** The 1 year figure for the part of the group on screen. */
export function selectYearGain(
  accountFiltered: boolean,
  year: YearPerformance | null | undefined,
): GainFigure {
  // The ledger rebuild covers a whole owner or group, not one account type.
  if (accountFiltered) return unavailable("accountFilter");
  return yearGainFigure(year);
}

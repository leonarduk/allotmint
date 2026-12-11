import { dayChangeShift, type DayChangeHolding } from "../lib/dayChange";
import {
  COST_BASIS_ESTIMATE,
  isCostBasisEstimate,
  isCostBasisUnreliable,
} from "../lib/costBasis";

export type ScopedHolding = DayChangeHolding & {
  source_account?: string;
  row_key: string;
};

const sum = (values: Array<number | null | undefined>): number =>
  values.reduce<number>((total, value) => total + (value ?? 0), 0);

/**
 * Combine account lots into one portfolio-level position per ticker.
 *
 * Dates and eligibility describe the oldest lot: its acquisition date is the
 * earliest date, days held is recalculated at the portfolio snapshot, and its
 * eligibility metadata is retained. Instrument metadata and prices come from
 * the first lot because they describe the ticker rather than an account lot.
 */
export const aggregateHoldingsByTicker = (
  holdings: ScopedHolding[],
  asOf: string,
): ScopedHolding[] => {
  const grouped = new Map<string, ScopedHolding[]>();
  holdings.forEach((holding) => {
    const lots = grouped.get(holding.ticker) ?? [];
    lots.push(holding);
    grouped.set(holding.ticker, lots);
  });

  return Array.from(grouped, ([ticker, lots]) => {
    const first = lots[0];
    const datedLots = lots
      .filter(
        (lot) =>
          lot.acquired_date && !Number.isNaN(Date.parse(lot.acquired_date)),
      )
      .sort(
        (left, right) =>
          Date.parse(left.acquired_date!) - Date.parse(right.acquired_date!),
      );
    const oldest = datedLots[0] ?? first;
    const acquiredDate = oldest.acquired_date ?? null;
    const snapshotTime = Date.parse(asOf);
    const acquiredTime = acquiredDate ? Date.parse(acquiredDate) : Number.NaN;
    const daysHeld =
      Number.isNaN(snapshotTime) || Number.isNaN(acquiredTime)
        ? oldest.days_held
        : Math.max(0, Math.floor((snapshotTime - acquiredTime) / 86_400_000));
    const lotCost = (lot: ScopedHolding): number =>
      ((lot.cost_basis_gbp ?? 0) > 0
        ? lot.cost_basis_gbp
        : lot.effective_cost_basis_gbp) ?? 0;
    const costBasis = sum(lots.map(lotCost));
    // Only lots with a real cost carry a gain (#8471): a zero cost or the
    // last-resort guessed cost (#7220) must not count as break-even.
    const gainLots = lots.filter(
      (lot) =>
        lot.gain_gbp != null &&
        !isCostBasisUnreliable(lot.cost_basis_source) &&
        lotCost(lot) > 0,
    );
    const gain = gainLots.length
      ? sum(gainLots.map((lot) => lot.gain_gbp))
      : null;
    const gainCost = sum(gainLots.map(lotCost));
    // One estimated lot (#10095) makes the combined row partly an estimate.
    // Any lot counts, not just gainLots (#11395): an estimate lot with no gain
    // of its own (unpriced, say) still adds its estimated cost to cost_basis_gbp,
    // so the row must not read as a plain book cost.
    const estimatedLot = lots.find((lot) =>
      isCostBasisEstimate(lot.cost_basis_source),
    );

    return {
      ...first,
      ticker,
      units: sum(lots.map((lot) => lot.units)),
      market_value_gbp: sum(lots.map((lot) => lot.market_value_gbp)),
      cost_basis_gbp: costBasis,
      effective_cost_basis_gbp: costBasis,
      gain_gbp: gain,
      gain_pct: gain !== null && gainCost > 0 ? (gain / gainCost) * 100 : null,
      cost_basis_source: estimatedLot
        ? COST_BASIS_ESTIMATE
        : gainLots.length
          ? gainLots[0].cost_basis_source
          : first.cost_basis_source,
      cost_basis_estimate_date:
        estimatedLot?.cost_basis_estimate_date ?? first.cost_basis_estimate_date,
      day_change_gbp: sum(lots.map((lot) => lot.day_change_gbp)),
      day_change_base_gbp: lots.some((lot) => lot.day_change_base_gbp != null)
        ? sum(lots.map((lot) => (lot.market_value_gbp ?? 0) - dayChangeShift(lot)))
        : undefined,
      acquired_date: acquiredDate,
      days_held: daysHeld,
      sell_eligible: oldest.sell_eligible,
      sell_block_reason: oldest.sell_block_reason,
      days_until_eligible: oldest.days_until_eligible,
      next_eligible_sell_date: oldest.next_eligible_sell_date,
      source_account: undefined,
      row_key: `all-${ticker}`,
    };
  });
};

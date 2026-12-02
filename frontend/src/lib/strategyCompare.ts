// Lines up two plans measured against the same targets: one row per asset
// class or sub-class, and within it one row per instrument, so a holding both
// owners have sits side by side.
import { keyRank } from './allocationTargets';
import type { RebalancePlan, RebalancePosition } from '../types';

export interface CompareFigures {
  value: number;
  pct: number;
  drift: number | null;
  inBand: boolean | null;
}

export interface CompareHolding {
  /** Null when no account has a GBP price. */
  value: number | null;
  pct: number | null;
}

export interface CompareInstrument {
  ticker: string;
  name: string | null;
  /** Null when that side does not hold the instrument. */
  left: CompareHolding | null;
  right: CompareHolding | null;
}

export interface CompareRow {
  key: string;
  label: string;
  /** A split class's total, shown above its sub-class rows. */
  isTotal: boolean;
  indent: boolean;
  target: number | null;
  left: CompareFigures;
  right: CompareFigures;
  instruments: CompareInstrument[];
}

type SourceRow = {
  asset_class: string;
  label: string;
  parent?: string | null;
  current_value: number;
  current_pct: number;
  target_pct: number | null;
  drift_pct: number | null;
  in_band?: boolean | null;
  holdings?: RebalancePosition[];
};

const sum = (a: number | null, b: number | null): number | null =>
  a == null ? b : b == null ? a : a + b;

/** Positions by ticker; one held in several accounts is combined. */
function byTicker(positions: RebalancePosition[]) {
  const found = new Map<string, CompareHolding & { name: string | null }>();
  for (const p of positions) {
    const prior = found.get(p.ticker);
    found.set(p.ticker, {
      name: prior?.name ?? p.name,
      value: sum(prior?.value ?? null, p.value_gbp),
      pct: sum(prior?.pct ?? null, p.pct),
    });
  }
  return found;
}

const weight = (h: CompareHolding | null) => h?.pct ?? 0;

/** Shared instruments first, then by the larger of the two weights. */
export function alignInstruments(
  left: RebalancePosition[],
  right: RebalancePosition[]
): CompareInstrument[] {
  const a = byTicker(left);
  const b = byTicker(right);
  return [...new Set([...a.keys(), ...b.keys()])]
    .map((ticker) => ({
      ticker,
      name: a.get(ticker)?.name ?? b.get(ticker)?.name ?? null,
      left: a.get(ticker) ?? null,
      right: b.get(ticker) ?? null,
    }))
    .sort(
      (x, y) =>
        Number(Boolean(y.left && y.right)) -
          Number(Boolean(x.left && x.right)) ||
        Math.max(weight(y.left), weight(y.right)) -
          Math.max(weight(x.left), weight(x.right)) ||
        x.ticker.localeCompare(y.ticker)
    );
}

/** A side's figures; a bucket it has no row for holds nothing. */
function figures(
  row: SourceRow | undefined,
  plan: RebalancePlan,
  target: number | null
): CompareFigures {
  if (row)
    return {
      value: row.current_value,
      pct: row.current_pct,
      drift: row.drift_pct,
      inBand: row.in_band ?? null,
    };
  const drift = target == null || plan.total_value <= 0 ? null : -target;
  return {
    value: 0,
    pct: 0,
    drift,
    inBand: drift == null ? null : Math.abs(drift) <= plan.policy.tolerance_pct,
  };
}

function mergeRows(
  left: SourceRow[],
  right: SourceRow[]
): Array<[SourceRow | undefined, SourceRow | undefined, SourceRow]> {
  const a = new Map(left.map((r) => [r.asset_class, r]));
  const b = new Map(right.map((r) => [r.asset_class, r]));
  return [...new Set([...a.keys(), ...b.keys()])]
    .sort((x, y) => keyRank(x) - keyRank(y))
    .map((key) => [a.get(key), b.get(key), (a.get(key) ?? b.get(key))!]);
}

export function compareRows(
  left: RebalancePlan,
  right: RebalancePlan
): CompareRow[] {
  const totals = new Map(
    mergeRows(left.class_totals ?? [], right.class_totals ?? []).map(
      (entry) => [entry[2].asset_class, entry]
    )
  );
  const emitted = new Set<string>();
  const rows: CompareRow[] = [];
  const build = (
    [a, b, any]: [SourceRow | undefined, SourceRow | undefined, SourceRow],
    isTotal: boolean,
    indent: boolean
  ): CompareRow => {
    const target = a?.target_pct ?? b?.target_pct ?? null;
    return {
      key: isTotal ? `total:${any.asset_class}` : any.asset_class,
      label: any.label,
      isTotal,
      indent,
      target,
      left: figures(a, left, target),
      right: figures(b, right, target),
      // A total's instruments are listed under its sub-class rows.
      instruments: isTotal
        ? []
        : alignInstruments(a?.holdings ?? [], b?.holdings ?? []),
    };
  };
  for (const entry of mergeRows(left.classes, right.classes)) {
    const parent = entry[2].parent;
    const total = parent != null ? totals.get(parent) : undefined;
    if (parent != null && total && !emitted.has(parent)) {
      emitted.add(parent);
      rows.push(build(total, true, false));
    }
    rows.push(build(entry, false, Boolean(total)));
  }
  if (left.unclassified_value > 0 || right.unclassified_value > 0) {
    const side = (plan: RebalancePlan): SourceRow => ({
      asset_class: 'unclassified',
      label: 'unclassified',
      current_value: plan.unclassified_value,
      current_pct: plan.unclassified_pct,
      target_pct: null,
      drift_pct: null,
      holdings: (plan.unclassified_holdings ?? []).map((h) => ({
        ticker: h.ticker,
        name: h.name,
        account_id: null,
        account: null,
        value_gbp: h.value,
        pct: plan.total_value > 0 ? (h.value / plan.total_value) * 100 : null,
      })),
    });
    const a = side(left);
    rows.push(build([a, side(right), a], false, false));
  }
  return rows;
}

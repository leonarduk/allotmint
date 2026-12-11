// Trailing price % change columns of HoldingsTable (#11628). The row fields are
// named apart from change_7d_pct etc, which HoldingsTable also fills from the
// forward-looking figures of a dated valuation.
import type { Holding, InstrumentSummary } from '../types';
import type { DayChangeHolding } from './dayChange';
import { compareMissingLast } from './compareMissingLast';

export const TRAILING_CHANGE_COLUMNS = [
  {
    key: 'change_1d',
    field: 'trailing_1d_pct',
    labelKey: 'holdingsTable.columns.change1d',
  },
  {
    key: 'change_7d',
    field: 'trailing_7d_pct',
    labelKey: 'holdingsTable.columns.change7d',
  },
  {
    key: 'change_1m',
    field: 'trailing_30d_pct',
    labelKey: 'holdingsTable.columns.change1m',
  },
  {
    key: 'change_3m',
    field: 'trailing_90d_pct',
    labelKey: 'holdingsTable.columns.change3m',
  },
  {
    key: 'change_6m',
    field: 'trailing_180d_pct',
    labelKey: 'holdingsTable.columns.change6m',
  },
  {
    key: 'change_1y',
    field: 'trailing_1y_pct',
    labelKey: 'holdingsTable.columns.change1y',
  },
] as const;

export type TrailingChangeColumn = (typeof TRAILING_CHANGE_COLUMNS)[number];
export type TrailingChangeField = TrailingChangeColumn['field'];
export type TrailingChanges = Record<TrailingChangeField, number | null>;

export const TRAILING_CHANGE_FIELDS: ReadonlySet<TrailingChangeField> = new Set(
  TRAILING_CHANGE_COLUMNS.map(({ field }) => field)
);

export const isTrailingChangeColumn = (key: string): boolean =>
  TRAILING_CHANGE_COLUMNS.some((column) => column.key === key);

export const trailingChangeField = (
  sortKey: string
): TrailingChangeField | null =>
  TRAILING_CHANGE_COLUMNS.find(({ field }) => field === sortKey)?.field ?? null;

type WeighedRow = { market_value_gbp?: number | null };

const isNum = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/**
 * % change of several positions together: their value now over their value at
 * the window start. Positions with no known change are left out of both. For
 * 1D this equals Day Change % (day change / (value - day change)).
 *
 * A total loss (-100%) leaves no value to recover its starting value from, so
 * mixed with other positions the combined figure is unknown, not theirs alone.
 */
export function combinedChangePct<T extends WeighedRow>(
  rows: T[],
  pctOf: (row: T) => number | null | undefined
): number | null {
  let now = 0;
  let start = 0;
  let totalLoss = false;
  for (const row of rows) {
    const pct = pctOf(row);
    const value = row.market_value_gbp;
    if (!isNum(pct) || !isNum(value)) continue;
    if (pct <= -100) {
      totalLoss = true;
      continue;
    }
    now += value;
    start += value / (1 + pct / 100);
  }
  if (totalLoss) return start ? null : -100;
  return start ? (now / start - 1) * 100 : null;
}

/** One lot's price change since the previous close, from its day change. */
export function dayChangePct(lot: DayChangeHolding): number | null {
  const value = lot.market_value_gbp;
  const change = lot.day_change_gbp;
  if (!isNum(value) || !isNum(change)) return null;
  const previous = lot.day_change_base_gbp ?? value - change;
  return Math.abs(previous) < 1e-9 ? null : (change / previous) * 100;
}

/**
 * Rows with their trailing changes: 1D from the lots' day change (so it follows
 * live quotes and the chosen date, like Day Change), the longer windows from the
 * instrument's price history. A rollup row combines every lot of its ticker.
 */
export function withTrailingChanges<T extends Holding | { ticker: string }>(
  rows: T[],
  lots: Holding[],
  instruments: InstrumentSummary[]
): (T & TrailingChanges)[] {
  const byTicker = new Map(instruments.map((row) => [row.ticker, row]));
  const lotsByTicker = new Map<string, Holding[]>();
  for (const lot of lots) {
    const known = lotsByTicker.get(lot.ticker);
    if (known) known.push(lot);
    else lotsByTicker.set(lot.ticker, [lot]);
  }
  return rows.map((row) => {
    const instrument = byTicker.get(row.ticker);
    // Only a rollup row carries lot_count; any other row is itself a lot.
    const own =
      'lot_count' in row
        ? (lotsByTicker.get(row.ticker) ?? [])
        : [row as Holding];
    return {
      ...row,
      trailing_1d_pct: combinedChangePct(own, dayChangePct),
      trailing_7d_pct: instrument?.change_7d_pct ?? null,
      trailing_30d_pct: instrument?.change_30d_pct ?? null,
      trailing_90d_pct: instrument?.change_90d_pct ?? null,
      trailing_180d_pct: instrument?.change_180d_pct ?? null,
      trailing_1y_pct: instrument?.change_1y_pct ?? null,
    };
  });
}

/** Groups ordered by their combined change, those with none last. */
export function sortGroupsByChange<G extends { rows: object[] }>(
  groups: readonly G[],
  field: TrailingChangeField,
  asc: boolean
): G[] {
  const total = (group: G) =>
    combinedChangePct(
      group.rows as (WeighedRow & Partial<TrailingChanges>)[],
      (row) => row[field]
    );
  return [...groups].sort((a, b) =>
    compareMissingLast(total(a), total(b), asc)
  );
}

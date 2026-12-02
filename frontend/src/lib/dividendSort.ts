import type {
  CurrencyAmounts,
  DividendHoldingRow,
  DividendPeriodRow,
} from './dividends';

export type PeriodSortKey = 'period' | 'payments' | 'amounts';

export type HoldingSortKey =
  | 'ticker'
  | 'marketValue'
  | 'payments'
  | 'lastPaid'
  | 'trailing12m'
  | 'total'
  | 'yield12m'
  | 'totalReturn12m'
  | 'volatility12m'
  | 'sharpe12m';

export interface SortState<K extends string> {
  key: K;
  asc: boolean;
}

/** Choosing the sorted column flips it; a new column starts at `startsAsc`. */
export function nextSort<K extends string>(
  current: SortState<K> | null,
  key: K,
  startsAsc: boolean
): SortState<K> {
  return current?.key === key
    ? { key, asc: !current.asc }
    : { key, asc: startsAsc };
}

/**
 * Different currencies are never added together (#9805), so amounts are
 * ordered by GBP first, then by each other currency in turn to break ties.
 */
function compareAmounts(a: CurrencyAmounts, b: CurrencyAmounts): number {
  const others = Object.keys({ ...a, ...b })
    .filter((currency) => currency !== 'GBP')
    .sort();
  for (const currency of ['GBP', ...others]) {
    const difference = (a[currency] ?? 0) - (b[currency] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

type Comparator<T> = (a: T, b: T) => number;

/** Sorts a copy; rows with no value for the column stay last either way. */
function sortRows<T>(
  rows: T[],
  asc: boolean,
  isMissing: (row: T) => boolean,
  compare: Comparator<T>
): T[] {
  return [...rows].sort((a, b) => {
    const missing = Number(isMissing(a)) - Number(isMissing(b));
    if (missing !== 0) return missing;
    if (isMissing(a)) return 0;
    return asc ? compare(a, b) : compare(b, a);
  });
}

const periodComparators: Record<
  PeriodSortKey,
  Comparator<DividendPeriodRow>
> = {
  period: (a, b) => a.period.localeCompare(b.period),
  payments: (a, b) => a.payments - b.payments,
  amounts: (a, b) => compareAmounts(a.amounts, b.amounts),
};

export function sortPeriodRows(
  rows: DividendPeriodRow[],
  { key, asc }: SortState<PeriodSortKey>
): DividendPeriodRow[] {
  return sortRows(
    rows,
    asc,
    (row) => key === 'period' && !row.period,
    periodComparators[key]
  );
}

const holdingComparators: Record<
  HoldingSortKey,
  Comparator<DividendHoldingRow>
> = {
  ticker: (a, b) => (a.ticker ?? '').localeCompare(b.ticker ?? ''),
  marketValue: (a, b) => (a.marketValueGbp ?? 0) - (b.marketValueGbp ?? 0),
  payments: (a, b) => a.payments - b.payments,
  lastPaid: (a, b) => (a.lastPaid ?? '').localeCompare(b.lastPaid ?? ''),
  trailing12m: (a, b) => compareAmounts(a.trailing12m, b.trailing12m),
  total: (a, b) => compareAmounts(a.total, b.total),
  yield12m: (a, b) => (a.yield12m?.pct ?? 0) - (b.yield12m?.pct ?? 0),
  totalReturn12m: (a, b) =>
    (a.totalReturn12m?.pct ?? 0) - (b.totalReturn12m?.pct ?? 0),
  volatility12m: (a, b) =>
    (a.risk12m?.volatilityPct ?? 0) - (b.risk12m?.volatilityPct ?? 0),
  sharpe12m: (a, b) => (a.risk12m?.sharpe ?? 0) - (b.risk12m?.sharpe ?? 0),
};

// `payments` counts a holding's whole history, whatever period or window is
// shown, so 0 means "never paid". A holding with history but nothing in the
// last 12 months is not missing: it sorts as a true zero.
const isMissingHoldingValue =
  (key: HoldingSortKey) => (row: DividendHoldingRow) => {
    if (key === 'ticker') return !row.ticker;
    if (key === 'lastPaid') return !row.lastPaid;
    if (key === 'marketValue') return row.marketValueGbp === null;
    // May be estimated from dividend history with no recorded payments.
    if (key === 'yield12m') return !row.yield12m;
    // From prices, so known for holdings that have never paid.
    if (key === 'totalReturn12m') return !row.totalReturn12m;
    if (key === 'volatility12m') return !row.risk12m;
    if (key === 'sharpe12m') return row.risk12m?.sharpe == null;
    return row.payments === 0;
  };

/** A null sort keeps the summary's own order (paying holdings first). */
export function sortHoldingRows(
  rows: DividendHoldingRow[],
  sort: SortState<HoldingSortKey> | null
): DividendHoldingRow[] {
  if (!sort) return rows;
  return sortRows(
    rows,
    sort.asc,
    isMissingHoldingValue(sort.key),
    holdingComparators[sort.key]
  );
}

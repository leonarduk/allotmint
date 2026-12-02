import type { Account, Holding, Transaction } from '../types';
import type { HoldingRisk } from './dividendRisk';
import { isCashInstrument } from './instruments';
import { normalizeDisplayCurrency } from './money';

/** Amounts in major units keyed by currency: never summed across currencies (#9805). */
export type CurrencyAmounts = Record<string, number>;

export type DividendPeriod = 'taxYear' | 'year' | 'month';

export interface DividendPeriodRow {
  period: string;
  amounts: CurrencyAmounts;
  payments: number;
}

export interface DividendHoldingRow {
  /** Upper-cased ticker, or null for payments not linked to a holding. */
  ticker: string | null;
  name: string | null;
  /** Dividend rows recorded. 0 means no history -- not "paid nothing". */
  payments: number;
  lastPaid: string | null;
  total: CurrencyAmounts;
  trailing12m: CurrencyAmounts;
  /** Some of this row is an estimate already counted in booked income (#11086). */
  includesAttributionOnly: boolean;
  /** Current market value of the position, GBP; null when not known. */
  marketValueGbp: number | null;
  /** Trailing 12-month yield on the current holding; null when not known. */
  yield12m: HoldingYield | null;
  /** Trailing 12-month total return on the holding; null when not known. */
  totalReturn12m: HoldingTotalReturn | null;
  /** 12-month volatility and Sharpe of the instrument; null when not known. */
  risk12m: HoldingRisk | null;
}

export interface HoldingTotalReturn {
  /** Price change plus income over the value at the window start, %. */
  pct: number;
  /** Some of the income is estimated from dividend history (#10351). */
  estimated: boolean;
  /** Some of it was bought within the window, so is measured from purchase. */
  partYear: boolean;
}

export interface HoldingYield {
  /** Trailing 12-month income over current market value, as a percentage. */
  pct: number;
  /** Some of the income is estimated from dividend history (#10351). */
  estimated: boolean;
}

export interface DividendSummary {
  total: CurrencyAmounts;
  trailing12m: CurrencyAmounts;
  periods: DividendPeriodRow[];
  holdings: DividendHoldingRow[];
  payments: number;
  /** Rows left out of every total because they carry no amount (#10062). */
  skippedNoAmount: number;
  /**
   * Estimated per-holding rows whose cash a booked income row (e.g. an HL
   * income sweep) already holds: shown per holding, left out of the totals.
   */
  attributionOnly: number;
}

interface Payment {
  date: Date | null;
  dateText: string | null;
  ticker: string | null;
  name: string | null;
  currency: string;
  amount: number;
  attributionOnly: boolean;
}

const add = (target: CurrencyAmounts, currency: string, amount: number) => {
  target[currency] = (target[currency] ?? 0) + amount;
};

const parseDate = (value: string | null | undefined): Date | null => {
  if (!value) return null;
  const parsed = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const toPayment = (tx: Transaction): Payment | null => {
  if (tx.amount_minor == null || !Number.isFinite(tx.amount_minor)) return null;
  const ticker = tx.ticker?.trim().toUpperCase() || null;
  return {
    date: parseDate(tx.date),
    dateText: tx.date ? tx.date.slice(0, 10) : null,
    ticker,
    name: tx.instrument_name ?? null,
    currency: normalizeDisplayCurrency(tx.currency || 'GBP'),
    amount: tx.amount_minor / 100,
    attributionOnly: tx.attribution_only === true,
  };
};

/** The period label a payment date falls into; UK tax years run 6 April to 5 April. */
export function periodLabel(date: Date, period: DividendPeriod): string {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  if (period === 'month') return `${year}-${String(month).padStart(2, '0')}`;
  if (period === 'year') return String(year);
  const startsNewTaxYear = month > 4 || (month === 4 && date.getUTCDate() >= 6);
  const start = startsNewTaxYear ? year : year - 1;
  return `${start}/${String((start + 1) % 100).padStart(2, '0')}`;
}

const trailingCutoff = (now: Date): Date => {
  const cutoff = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
  return cutoff;
};

/**
 * Distinct current holdings by upper-cased ticker, keeping the first name
 * seen. Cash positions never pay dividends, so they are left out.
 */
export function holdingsFromAccounts(
  accounts: Account[]
): Map<string, string | null> {
  const held = new Map<string, string | null>();
  for (const account of accounts) {
    for (const holding of account.holdings ?? []) {
      const ticker = holding.ticker?.trim().toUpperCase();
      if (
        !ticker ||
        isCashInstrument({ ticker, instrument_type: holding.instrument_type })
      )
        continue;
      if (!held.has(ticker)) held.set(ticker, holding.name || null);
    }
  }
  return held;
}

/**
 * Current market value in GBP per held ticker, summed across accounts. If any
 * open position in a ticker has no value, the ticker has no entry rather than
 * a figure for only part of the holding.
 */
export function marketValuesFromAccounts(
  accounts: Account[]
): Map<string, number> {
  const values = new Map<string, number>();
  const unknown = new Set<string>();
  for (const holding of accounts.flatMap((a) => a.holdings ?? [])) {
    const ticker = holding.ticker?.trim().toUpperCase();
    // A closed position (no units) holds nothing to value.
    if (!ticker || holding.units === 0) continue;
    const value = holding.market_value_gbp ?? 0;
    if (value <= 0) unknown.add(ticker);
    else values.set(ticker, (values.get(ticker) ?? 0) + value);
  }
  for (const ticker of unknown) values.delete(ticker);
  return values;
}

/** For a position with no `yield_pct`: is its income unknown, rather than nil? */
const trailingIncomeUnknown = (holding: Holding): boolean =>
  holding.income_gbp == null || holding.trailing_income_unknown === true;

/**
 * Trailing 12-month yield per held ticker, from the backend's per-position
 * `yield_pct` (#7019), weighted by market value across accounts. The weights
 * are known-income value only: a position whose income is unknown (or that has
 * no value) is left out of both income and value, because yield belongs to the
 * instrument and counting that value would treat unknown income as zero. A null
 * `yield_pct` with a known `income_gbp` (lifetime income) means nothing was
 * received in the window, so its value still counts, unless
 * `trailing_income_unknown` says that can't be told (#11513). A ticker that received
 * nothing has no entry rather than a 0% yield.
 */
export function yieldsFromAccounts(
  accounts: Account[]
): Map<string, HoldingYield> {
  const pooled = new Map<
    string,
    { income: number; value: number; estimated: boolean }
  >();
  for (const holding of accounts.flatMap((a) => a.holdings ?? [])) {
    const ticker = holding.ticker?.trim().toUpperCase();
    const value = holding.market_value_gbp ?? 0;
    const pct = holding.yield_pct ?? null;
    if (!ticker || value <= 0) continue;
    if (pct === null && trailingIncomeUnknown(holding)) continue;
    const pool = pooled.get(ticker) ?? {
      income: 0,
      value: 0,
      estimated: false,
    };
    pool.value += value;
    pool.income += ((pct ?? 0) / 100) * value;
    pool.estimated ||= holding.income_estimated === true;
    pooled.set(ticker, pool);
  }
  return new Map(
    [...pooled]
      .filter(([, pool]) => pool.income > 0)
      .map(([ticker, { income, value, estimated }]) => [
        ticker,
        { pct: (income / value) * 100, estimated },
      ])
  );
}

/**
 * Trailing 12-month total return per held ticker: the backend's per-position
 * price change (`change_1y_gbp`, #10746) plus the income behind `yield_pct`,
 * over the value at the start of the window, pooled across accounts. If any
 * position in a ticker has an unknown value, price change or income, the
 * ticker has no entry rather than a figure for only part of the holding.
 * `income_gbp` is lifetime income. With it known, a null `yield_pct` means no
 * income was received in the window, and adds nothing, unless
 * `trailing_income_unknown` says that can't be told (#11513).
 */
export function totalReturnsFromAccounts(
  accounts: Account[]
): Map<string, HoldingTotalReturn> {
  const pooled = new Map<
    string,
    { gain: number; start: number; estimated: boolean; partYear: boolean }
  >();
  const unknown = new Set<string>();
  for (const holding of accounts.flatMap((a) => a.holdings ?? [])) {
    const ticker = holding.ticker?.trim().toUpperCase();
    // A closed position (no units) holds nothing to measure.
    if (!ticker || holding.units === 0) continue;
    const value = holding.market_value_gbp ?? 0;
    const change = holding.change_1y_gbp ?? null;
    const pct = holding.yield_pct ?? null;
    const incomeUnknown = pct === null && trailingIncomeUnknown(holding);
    if (value <= 0 || change === null || incomeUnknown || value <= change) {
      unknown.add(ticker);
      continue;
    }
    const start = value - change;
    const pool = pooled.get(ticker) ?? {
      gain: 0,
      start: 0,
      estimated: false,
      partYear: false,
    };
    pool.gain += change + ((pct ?? 0) / 100) * value;
    pool.start += start;
    pool.estimated ||= holding.income_estimated === true;
    pool.partYear ||= holding.days_held != null && holding.days_held < 365;
    pooled.set(ticker, pool);
  }
  return new Map(
    [...pooled]
      .filter(([ticker]) => !unknown.has(ticker))
      .map(([ticker, { gain, start, estimated, partYear }]) => [
        ticker,
        { pct: (gain / start) * 100, estimated, partYear },
      ])
  );
}

const emptyHoldingRow = (
  ticker: string | null,
  name: string | null
): DividendHoldingRow => ({
  ticker,
  name,
  payments: 0,
  lastPaid: null,
  total: {},
  trailing12m: {},
  includesAttributionOnly: false,
  marketValueGbp: null,
  yield12m: null,
  totalReturn12m: null,
  risk12m: null,
});

const sortHoldings = (rows: DividendHoldingRow[]) =>
  rows.sort((a, b) => {
    // Paying holdings first, then unattributed, then holdings with no history.
    const rank = (r: DividendHoldingRow) =>
      r.payments === 0 ? 2 : r.ticker ? 0 : 1;
    return rank(a) - rank(b) || (a.ticker ?? '').localeCompare(b.ticker ?? '');
  });

/**
 * Summarise dividend transactions by period and by holding. Current holdings
 * with no dividend rows are listed with `payments: 0` so the page can say
 * "no dividends recorded" instead of showing a misleading zero amount.
 */
export function summariseDividends(
  transactions: Transaction[],
  options: {
    period: DividendPeriod;
    now?: Date;
    holdings?: Map<string, string | null>;
    marketValues?: Map<string, number>;
    yields?: Map<string, HoldingYield>;
    totalReturns?: Map<string, HoldingTotalReturn>;
    risks?: Map<string, HoldingRisk>;
  }
): DividendSummary {
  const cutoff = trailingCutoff(options.now ?? new Date());
  const total: CurrencyAmounts = {};
  const trailing12m: CurrencyAmounts = {};
  const periods = new Map<string, DividendPeriodRow>();
  const holdings = new Map<string, DividendHoldingRow>();
  let payments = 0;
  let skippedNoAmount = 0;
  let attributionOnly = 0;

  for (const tx of transactions) {
    const payment = toPayment(tx);
    if (!payment) {
      skippedNoAmount += 1;
      continue;
    }
    const inTrailing = payment.date !== null && payment.date > cutoff;
    if (payment.attributionOnly) {
      // Its cash is already in a booked (unlinked) row: attribute, don't add.
      attributionOnly += 1;
    } else {
      payments += 1;
      add(total, payment.currency, payment.amount);
      if (inTrailing) add(trailing12m, payment.currency, payment.amount);

      const label = payment.date
        ? periodLabel(payment.date, options.period)
        : '';
      const periodRow = periods.get(label) ?? {
        period: label,
        amounts: {},
        payments: 0,
      };
      add(periodRow.amounts, payment.currency, payment.amount);
      periodRow.payments += 1;
      periods.set(label, periodRow);
    }

    const key = payment.ticker ?? '';
    const row =
      holdings.get(key) ?? emptyHoldingRow(payment.ticker, payment.name);
    row.payments += 1;
    row.includesAttributionOnly ||= payment.attributionOnly;
    row.name = row.name ?? payment.name;
    add(row.total, payment.currency, payment.amount);
    if (inTrailing) add(row.trailing12m, payment.currency, payment.amount);
    if (
      payment.dateText &&
      (!row.lastPaid || payment.dateText > row.lastPaid)
    ) {
      row.lastPaid = payment.dateText;
    }
    holdings.set(key, row);
  }

  for (const [ticker, name] of options.holdings ?? []) {
    const existing = holdings.get(ticker);
    if (existing) existing.name = existing.name ?? name;
    else holdings.set(ticker, emptyHoldingRow(ticker, name));
  }

  for (const row of holdings.values()) {
    row.marketValueGbp =
      (row.ticker ? options.marketValues?.get(row.ticker) : null) ?? null;
    row.yield12m = (row.ticker && options.yields?.get(row.ticker)) || null;
    row.totalReturn12m =
      (row.ticker && options.totalReturns?.get(row.ticker)) || null;
    row.risk12m = (row.ticker && options.risks?.get(row.ticker)) || null;
  }

  // Newest period first; undated payments ("") sort last.
  const periodRows = [...periods.values()].sort((a, b) =>
    a.period === ''
      ? 1
      : b.period === ''
        ? -1
        : b.period.localeCompare(a.period)
  );

  return {
    total,
    trailing12m,
    periods: periodRows,
    holdings: sortHoldings([...holdings.values()]),
    payments,
    skippedNoAmount,
    attributionOnly,
  };
}

/**
 * Booked dividends with no ticker (e.g. Hargreaves Lansdown's "Transfer from
 * Income Account") that the owner can split per holding, from their broker's
 * income statement (#10060). Estimates are never listed: they are not booked.
 */
export function unattributedDividends(
  transactions: Transaction[]
): Transaction[] {
  // Same rule as the backend's attribute_booked_dividend, so nothing listed
  // here is refused on save.
  return transactions.filter(
    (tx) =>
      !!tx.id &&
      ['DIVIDEND', 'DIVIDENDS'].includes((tx.type ?? '').toUpperCase()) &&
      !tx.ticker?.trim() &&
      !tx.estimated &&
      !tx.attribution_only &&
      tx.amount_minor != null &&
      tx.amount_minor > 0
  );
}

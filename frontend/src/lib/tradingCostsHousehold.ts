import type {
  TradingCostReport,
  TradingCostTotals,
  TradingCostTrade,
} from '../tradingCostTypes';

/** Owner value meaning "every owner" on the Trading Costs page (#11690). */
export const HOUSEHOLD = '__household__';

const COUNT_KEYS = [
  'trades',
  'trades_with_fees',
  'trades_without_fees',
  'trades_without_breakdown',
  'trades_without_consideration',
  'trades_with_unfit_breakdown',
  'trades_with_stamp_duty_recorded',
  'trades_with_fx_charge_recorded',
] as const;
const MONEY_KEYS = [
  'dealing_gbp',
  'stamp_duty_gbp',
  'fx_charge_gbp',
  'total_gbp',
  'consideration_gbp',
] as const;

/** Sum of the known amounts; null only when none is known, so unknown never becomes 0. */
function sumKnown(values: (number | null)[]): number | null {
  const known = values.filter((v): v is number => v !== null);
  return known.length === 0
    ? null
    : Math.round(known.reduce((a, b) => a + b, 0) * 100) / 100;
}

export function mergeTotals(rows: TradingCostTotals[]): TradingCostTotals {
  const out = { cost_pct: null } as unknown as TradingCostTotals;
  COUNT_KEYS.forEach((key) => {
    out[key] = rows.reduce((sum, row) => sum + row[key], 0);
  });
  MONEY_KEYS.forEach((key) => {
    out[key] = sumKnown(rows.map((row) => row[key]));
  });
  return out;
}

/**
 * One report over several owners: totals, years, accounts and trades are
 * combined; the per-owner tariff replay is not (it depends on each owner's
 * holdings), and the cost percentage is left unknown rather than guessed.
 * Account labels are prefixed with the owner's name from `ownerNames`.
 */
export function mergeReports(
  reports: TradingCostReport[],
  ownerNames: Map<string, string>
): TradingCostReport {
  const ownerName = (owner: string) => ownerNames.get(owner) ?? owner;
  const years = new Map<string, TradingCostTotals[]>();
  reports.forEach((r) =>
    r.by_year.forEach((row) => {
      years.set(row.year, [...(years.get(row.year) ?? []), row]);
    })
  );
  const charges = new Map<string, number>();
  reports.forEach((r) =>
    r.account_charges_by_year.forEach((row) =>
      charges.set(
        row.year,
        (charges.get(row.year) ?? 0) + row.account_charges_gbp
      )
    )
  );
  return {
    owner: HOUSEHOLD,
    today: reports.map((r) => r.today).sort().pop() ?? '',
    totals: mergeTotals(reports.map((r) => r.totals)),
    bookkeeping_rows_excluded: reports.reduce(
      (s, r) => s + r.bookkeeping_rows_excluded,
      0
    ),
    by_year: [...years.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([year, rows]) => ({ year, ...mergeTotals(rows) })),
    by_account: reports.flatMap((r) =>
      r.by_account.map((row) => ({
        ...row,
        owner: r.owner,
        account_id: row.account,
        account: `${r.owner}:${row.account}`,
        account_label: `${ownerName(r.owner)} ${row.account_label}`,
      }))
    ),
    account_charges_last_12_months_gbp: reports.reduce(
      (s, r) => s + (r.account_charges_last_12_months_gbp ?? 0),
      0
    ),
    account_charges_by_year: [...charges.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([year, value]) => ({
        year,
        account_charges_gbp: Math.round(value * 100) / 100,
      })),
    trades: reports.flatMap((r) =>
      r.trades.map((trade) => ({ ...trade, owner: r.owner }))
    ),
    excluded_accounts: reports.flatMap((r) =>
      r.excluded_accounts.map((a) => ({
        ...a,
        owner: r.owner,
        account_label: `${ownerName(r.owner)} ${a.account_label}`,
      }))
    ),
    spread: { status: 'not_measured' },
    platforms: [],
    tariff_origin: reports[0]?.tariff_origin ?? '',
    stale_after_days: reports[0]?.stale_after_days ?? 0,
    not_covered: reports[0]?.not_covered ?? [],
  };
}

/** Fees on trades dated in the 365 days to `today`, the Dashboard's window (#11690). */
export function lastTwelveMonths(
  trades: TradingCostTrade[],
  today: string,
  accountCharges = 0
): { total: number | null; trades: number; unknown: number } {
  const end = Date.parse(today);
  const start = end - 365 * 86400000;
  const inWindow = trades.filter((t) => {
    const day = t.date ? Date.parse(t.date) : NaN;
    return day >= start && day <= end;
  });
  return {
    total: sumKnown([...inWindow.map((t) => t.total_gbp), accountCharges]),
    trades: inWindow.length,
    unknown: inWindow.filter((t) => t.total_gbp === null).length,
  };
}

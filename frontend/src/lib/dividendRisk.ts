// 12-month volatility and Sharpe ratio per holding on the Dividends page, from
// the screener's risk/return engine (GET /screener/risk-return, total return
// with dividends reinvested, in GBP).
import type { RiskReturnBasis, ScreenerRiskReturn } from '../types';

export const RISK_WINDOW_YEARS = 1;

export interface HoldingRisk {
  /** Annualised volatility, %. */
  volatilityPct: number;
  /** Null when no risk-free rate is stored for the window. */
  sharpe: number | null;
  /** "price" or "partial": dividends are missing from some or all of it. */
  basis: RiskReturnBasis;
}

/** A series ending this long before the newest one doesn't cover "now". */
const MAX_LAG_DAYS = 10;

/** The engine rejects a whole request for one ticker it can't parse. */
export const riskTickers = (tickers: Iterable<string>): string[] =>
  [...tickers].filter((t) => /^[A-Z0-9-]+(\.[A-Z0-9-]+)*$/.test(t)).sort();

const daysBetween = (from: string, to: string) =>
  (Date.parse(to) - Date.parse(from)) / 86_400_000;

/**
 * GBP figures by upper-cased requested ticker. A ticker with no stored prices,
 * under a year of history or a series that stopped early has no entry.
 */
export function risksFromPayload(
  data: ScreenerRiskReturn | null
): Map<string, HoldingRisk> {
  const risks = new Map<string, HoldingRisk>();
  for (const row of data?.rows ?? []) {
    const stats = row.windows?.[String(RISK_WINDOW_YEARS)]?.gbp;
    if (stats?.volatility == null) continue;
    if (
      data?.as_of &&
      row.last_date &&
      daysBetween(row.last_date, data.as_of) > MAX_LAG_DAYS
    )
      continue;
    risks.set((row.requested || row.ticker).toUpperCase(), {
      volatilityPct: stats.volatility * 100,
      sharpe: stats.sharpe ?? null,
      basis: row.return_basis,
    });
  }
  return risks;
}

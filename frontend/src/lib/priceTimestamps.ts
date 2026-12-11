import type { Account } from '../types';
import { isCashInstrument } from './instruments';

export type LatestPriceTimes = {
  /** ISO time the market gave the newest quote used, or null if none is used. */
  quoteTime: string | null;
  /** `YYYY-MM-DD` of the newest stored close used, or null if none is used. */
  closeDate: string | null;
};

/**
 * The newest prices behind the figures for `accounts`. A holding priced from a
 * quote carries `last_price_time`; one priced from a stored close only carries
 * `last_price_date`. Cash (a constant 1) and unpriced holdings are ignored.
 */
export function latestPriceTimes(accounts: Account[]): LatestPriceTimes {
  let quoteTime: string | null = null;
  let closeDate: string | null = null;
  for (const holding of accounts.flatMap((a) => a.holdings ?? [])) {
    if (
      !holding.units ||
      holding.market_value_gbp == null ||
      isCashInstrument({
        instrument_type: holding.instrument_type,
        ticker: holding.ticker,
      })
    ) {
      continue;
    }
    const time = holding.last_price_time;
    if (time) {
      if (!quoteTime || Date.parse(time) > Date.parse(quoteTime)) {
        quoteTime = time;
      }
    } else if (holding.last_price_date) {
      const day = holding.last_price_date.slice(0, 10);
      if (!closeDate || day > closeDate) closeDate = day;
    }
  }
  return { quoteTime, closeDate };
}

/** A quote's date and time in the browser's locale and timezone. */
export function formatQuoteTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

/** A close's calendar date in the browser's locale; UTC so it never shifts. */
export function formatCloseDate(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  });
}

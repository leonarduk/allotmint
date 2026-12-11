import type { LiveQuote } from '../api';
import type { Account, Holding } from '../types';
import type { DayChangeHolding } from './dayChange';
import { isCashInstrument } from './instruments';

const round2 = (v: number) => Math.round(v * 100) / 100;
const isNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/**
 * One holding's movement since the previous close at a live quote: units x
 * (price - previous close), the previous close taken in GBP at the quote's own
 * FX (price_gbp / (1 + change_pct)). Null when the holding or quote can't say.
 */
function withLiveDayChange(
  h: Holding,
  quote: LiveQuote
): DayChangeHolding | null {
  const { units } = h;
  if (
    !isNum(units) ||
    units === 0 ||
    // An unpriced holding is in no total, so it adds no day change to one.
    !isNum(h.market_value_gbp) ||
    !isNum(quote.price_gbp) ||
    !isNum(quote.change_pct) ||
    quote.change_pct <= -100
  )
    return null;

  const previousGbp = quote.price_gbp / (1 + quote.change_pct / 100);
  return {
    ...h,
    day_change_gbp: round2(units * (quote.price_gbp - previousGbp)),
    day_change_base_gbp: round2(units * previousGbp),
  };
}

export type LiveDayChange = {
  accounts: Account[];
  /** ISO time of the newest quote used; null when no day change came from one. */
  quoteTime: string | null;
};

/**
 * Every figure on a page is valued at the stored prices, the same basis as
 * Pension Forecast and Strategy (#12074). Live quotes only replace today's
 * change on the non-cash holdings they cover: values, gains, returns and
 * allocations are left alone.
 */
export function applyLiveDayChange(
  accounts: Account[],
  quotes: Record<string, LiveQuote>
): LiveDayChange {
  let quoteTime: string | null = null;
  const result = accounts.map((account) => {
    let changed = false;
    const holdings = (account.holdings ?? []).map((h) => {
      const quote = quotes[(h.ticker ?? '').toUpperCase()];
      if (
        !quote ||
        isCashInstrument({
          instrument_type: h.instrument_type,
          ticker: h.ticker,
        })
      ) {
        return h;
      }
      const live = withLiveDayChange(h, quote);
      if (!live) return h;
      changed = true;
      if (!quoteTime || Date.parse(quote.timestamp) > Date.parse(quoteTime)) {
        quoteTime = quote.timestamp;
      }
      return live;
    });
    return changed ? { ...account, holdings } : account;
  });
  return { accounts: quoteTime ? result : accounts, quoteTime };
}

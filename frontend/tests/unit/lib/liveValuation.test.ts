import { describe, expect, it } from 'vitest';

import type { LiveQuote } from '@/api';
import { computePortfolioTotals } from '@/components/PortfolioSummary';
import { dayChangePct } from '@/lib/holdingsTrailingChanges';
import { applyLiveDayChange } from '@/lib/liveValuation';
import type { Account, Holding } from '@/types';
import { personSnapshot } from '@/utils/householdSnapshot';

const quote = (overrides: Partial<LiveQuote> = {}): LiveQuote => ({
  price: 12,
  price_gbp: 12,
  currency: 'GBP',
  previous_close: 11.5,
  change_pct: 4.347826086956522, // 12 vs 11.5
  timestamp: '2026-10-08T10:15:00Z',
  market_state: 'REGULAR',
  is_stale: false,
  ...overrides,
});

// 10 units at a stored £10.
const holding = (overrides: Partial<Holding> = {}): Holding => ({
  ticker: 'VOD.L',
  name: 'Vodafone',
  units: 10,
  price: 10,
  current_price_gbp: 10,
  market_value_gbp: 100,
  gain_gbp: 20,
  gain_pct: 25,
  total_return_gbp: 30,
  total_return_pct: (30 / 90) * 100,
  day_change_gbp: 1,
  is_stale: true,
  instrument_type: 'Equity',
  ...overrides,
});

const account = (holdings: Holding[], value = 150): Account => ({
  account_type: 'ISA',
  currency: 'GBP',
  value_estimate_gbp: value,
  holdings,
});

describe('applyLiveDayChange (#12074)', () => {
  it("changes only a quoted holding's day change, leaving its stored value", () => {
    const stored = holding();
    const { accounts, quoteTime } = applyLiveDayChange([account([stored])], {
      'VOD.L': quote(),
    });
    const h = accounts[0].holdings[0];

    expect(h).toEqual({
      ...stored,
      day_change_gbp: 5, // 10 x (12 - 11.5)
      day_change_base_gbp: 115, // 10 x 11.5
    });
    expect(accounts[0].value_estimate_gbp).toBe(150);
    expect(quoteTime).toBe('2026-10-08T10:15:00Z');
  });

  it('keeps the total at the stored value and the day % at the quoted move', () => {
    const { accounts } = applyLiveDayChange([account([holding()], 100)], {
      'VOD.L': quote(),
    });
    const totals = computePortfolioTotals(accounts);

    expect(totals.totalValue).toBe(100);
    expect(totals.totalDayChange).toBe(5);
    expect(totals.totalDayChangePct).toBeCloseTo((5 / 115) * 100);
    expect(dayChangePct(accounts[0].holdings[0])).toBeCloseTo((5 / 115) * 100);
  });

  it('matches tickers case-insensitively and leaves cash and unquoted holdings alone', () => {
    const cash = holding({
      ticker: 'CASH.GBP',
      instrument_type: 'Cash',
      market_value_gbp: 50,
    });
    const other = holding({ ticker: 'BP.L' });
    const { accounts } = applyLiveDayChange(
      [account([holding({ ticker: 'vod.l' }), cash, other])],
      { 'VOD.L': quote(), 'CASH.GBP': quote({ price_gbp: 2 }) }
    );

    expect(accounts[0].holdings[0].day_change_gbp).toBe(5);
    expect(accounts[0].holdings[1]).toBe(cash);
    expect(accounts[0].holdings[2]).toBe(other);
  });

  it('gives the newest quote time used', () => {
    const { quoteTime } = applyLiveDayChange(
      [account([holding(), holding({ ticker: 'BP.L' })])],
      {
        'VOD.L': quote(),
        'BP.L': quote({ timestamp: '2026-10-08T11:00:00Z' }),
      }
    );
    expect(quoteTime).toBe('2026-10-08T11:00:00Z');
  });

  it('returns the input when no quote can say how today moved', () => {
    const input = [
      account([holding(), holding({ ticker: 'MISS.N', market_value_gbp: null })]),
    ];
    for (const quotes of [
      {},
      { 'BP.L': quote() },
      { 'VOD.L': quote({ change_pct: null }) },
      { 'MISS.N': quote() },
    ]) {
      const { accounts, quoteTime } = applyLiveDayChange(input, quotes);
      expect(accounts).toBe(input);
      expect(quoteTime).toBeNull();
    }
  });
});

describe('Dashboard and Pension Forecast totals (#12074)', () => {
  it("match for the same owner while live quotes move today's change", () => {
    const accounts = [
      { ...account([holding()], 100), account_type: 'sipp' },
      { ...account([holding({ ticker: 'BP.L' })], 100), account_type: 'isa' },
    ];
    const dashboard = applyLiveDayChange(accounts, {
      'VOD.L': quote(),
      'BP.L': quote(),
    });
    const forecast = personSnapshot(accounts);

    expect(dashboard.quoteTime).not.toBeNull();
    expect(computePortfolioTotals(dashboard.accounts).totalValue).toBe(
      forecast.pensionTotal + forecast.savingsTotal
    );
  });
});

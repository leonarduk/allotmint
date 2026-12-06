import { describe, expect, it } from 'vitest';
import type { LiveQuote } from '@/api';
import type { Account, InstrumentSummary } from '@/types';
import {
  applyLiveQuotes,
  applyLiveQuotesToInstruments,
} from '@/lib/liveValuation';

const quote = (price_gbp: number): LiveQuote =>
  ({ price_gbp, timestamp: '2026-01-02T10:00:00Z', is_stale: false }) as LiveQuote;

const row = (over: Partial<InstrumentSummary>): InstrumentSummary => ({
  ticker: 'AAA.L',
  name: 'Alpha',
  units: 10,
  market_value_gbp: 100,
  gain_gbp: 20,
  ...over,
});

describe('applyLiveQuotesToInstruments (#11691)', () => {
  it('moves market value and gain by the same delta', () => {
    const [out] = applyLiveQuotesToInstruments([row({})], { 'AAA.L': quote(11.5) });
    expect(out.market_value_gbp).toBe(115);
    expect(out.gain_gbp).toBe(35);
    expect(out.last_price_gbp).toBe(11.5);
  });

  it('leaves cash and unquoted rows alone and returns input when nothing applies', () => {
    const rows = [
      row({}),
      row({ ticker: 'CASH.GBP', instrument_type: 'cash', units: 5, market_value_gbp: 5 }),
    ];
    expect(applyLiveQuotesToInstruments(rows, {})).toBe(rows);
    const out = applyLiveQuotesToInstruments(rows, { 'CASH.GBP': quote(2) });
    expect(out).toBe(rows);
  });

  it('matches the Dashboard valuation total and gain for the same quotes', () => {
    const accounts = [
      {
        account_type: 'ISA',
        currency: 'GBP',
        value_estimate_gbp: 100,
        holdings: [
          { ticker: 'AAA.L', units: 10, market_value_gbp: 100, gain_gbp: 20 },
        ],
      },
    ] as unknown as Account[];
    const quotes = { 'AAA.L': quote(10.17) };
    const dash = applyLiveQuotes(accounts, quotes)[0].holdings[0];
    const [sector] = applyLiveQuotesToInstruments([row({})], quotes);
    expect(sector.market_value_gbp).toBe(dash.market_value_gbp);
    expect(sector.gain_gbp).toBe(dash.gain_gbp);
  });
});

describe('applyLiveQuotesToInstruments edge cases', () => {
  it('keeps an unknown gain and skips rows without a stored value', () => {
    const rows = [
      row({ ticker: 'BBB.L', gain_gbp: undefined as unknown as number }),
      row({ ticker: 'CCC.L', market_value_gbp: undefined as unknown as number }),
    ];
    const out = applyLiveQuotesToInstruments(rows, {
      'BBB.L': quote(11),
      'CCC.L': quote(11),
    });
    expect(out[0].market_value_gbp).toBe(110);
    expect(out[0].gain_gbp).toBeUndefined();
    expect(out[1]).toBe(rows[1]);
  });
});

describe('applyLiveQuotesToInstruments multi-row and null gain', () => {
  it('sums to the Dashboard total across several holdings and leaves null gain null', () => {
    const accounts = [
      {
        account_type: 'ISA',
        currency: 'GBP',
        value_estimate_gbp: 300,
        holdings: [
          { ticker: 'AAA.L', units: 3, market_value_gbp: 100, gain_gbp: 10 },
          { ticker: 'BBB.L', units: 7, market_value_gbp: 200, gain_gbp: 20 },
        ],
      },
    ] as unknown as Account[];
    const quotes = { 'AAA.L': quote(33.337), 'BBB.L': quote(28.571) };
    const dash = applyLiveQuotes(accounts, quotes)[0].holdings;
    const rows = applyLiveQuotesToInstruments(
      [
        row({ ticker: 'AAA.L', units: 3, market_value_gbp: 100, gain_gbp: 10 }),
        row({ ticker: 'BBB.L', units: 7, market_value_gbp: 200, gain_gbp: 20 }),
      ],
      quotes
    );
    const sum = (xs: { market_value_gbp?: number | null }[]) =>
      Math.round(xs.reduce((a, x) => a + (x.market_value_gbp ?? 0), 0) * 100);
    expect(sum(rows)).toBe(sum(dash));
    const [nullGain] = applyLiveQuotesToInstruments(
      [row({ gain_gbp: null as unknown as number })],
      { 'AAA.L': quote(11) }
    );
    expect(nullGain.gain_gbp).toBeNull();
  });
});

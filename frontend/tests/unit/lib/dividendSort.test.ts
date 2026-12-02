import { describe, expect, it } from 'vitest';
import { summariseDividends, type CurrencyAmounts } from '@/lib/dividends';
import type { Transaction } from '@/types';
import {
  sortHoldingRows,
  sortPeriodRows,
  type HoldingSortKey,
} from '@/lib/dividendSort';

const dividend = (
  ticker: string,
  date: string,
  amount_minor: number
): Transaction => ({
  owner: 'alex',
  account: 'isa',
  type: 'DIVIDEND',
  currency: 'GBP',
  ticker,
  date,
  amount_minor,
});

const row = (period: string, amounts: CurrencyAmounts) => ({
  period,
  amounts,
  payments: 1,
});

describe('sortHoldingRows', () => {
  const summary = summariseDividends(
    [
      dividend('OLD.L', '2020-01-10', 90000),
      dividend('NEW.L', '2026-11-10', 500),
    ],
    {
      period: 'taxYear',
      now: new Date('2026-12-01T00:00:00Z'),
      holdings: new Map([['NEVER.L', null]]),
    }
  );
  const order = (key: HoldingSortKey, asc: boolean) =>
    sortHoldingRows(summary.holdings, { key, asc }).map((r) => r.ticker);

  it('sorts a holding with nothing in the last 12 months as zero', () => {
    expect(order('trailing12m', true)).toEqual(['OLD.L', 'NEW.L', 'NEVER.L']);
    expect(order('trailing12m', false)).toEqual(['NEW.L', 'OLD.L', 'NEVER.L']);
    expect(order('total', false)).toEqual(['OLD.L', 'NEW.L', 'NEVER.L']);
  });

  it('keeps the summary order until a column is chosen', () => {
    expect(sortHoldingRows(summary.holdings, null)).toBe(summary.holdings);
  });
});

describe('sortPeriodRows', () => {
  it('keeps undated payments last in both directions', () => {
    const rows = [
      row('', { GBP: 1 }),
      row('2024', { GBP: 2 }),
      row('2025', {}),
    ];

    for (const asc of [true, false]) {
      const sorted = sortPeriodRows(rows, { key: 'period', asc });
      expect(sorted.at(-1)?.period).toBe('');
    }
  });

  it('orders by GBP first and only breaks ties with other currencies', () => {
    const rows = [
      row('a', { GBP: 10, USD: 5 }),
      row('b', { GBP: 11 }),
      row('c', { GBP: 10, USD: 1 }),
      row('d', { USD: 100 }),
    ];

    const sorted = sortPeriodRows(rows, { key: 'amounts', asc: false });

    expect(sorted.map((r) => r.period)).toEqual(['b', 'a', 'c', 'd']);
  });
});

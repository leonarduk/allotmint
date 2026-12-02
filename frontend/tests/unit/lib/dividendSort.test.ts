import { describe, expect, it } from 'vitest';
import type { CurrencyAmounts } from '@/lib/dividends';
import { sortPeriodRows } from '@/lib/dividendSort';

const row = (period: string, amounts: CurrencyAmounts) => ({
  period,
  amounts,
  payments: 1,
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

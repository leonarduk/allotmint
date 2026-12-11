import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PriceTimestamps } from '@/components/PriceTimestamps';
import {
  formatCloseDate,
  formatQuoteTime,
  latestPriceTimes,
} from '@/lib/priceTimestamps';
import type { Account, Holding } from '@/types';

const holding = (over: Partial<Holding>): Holding => ({
  ticker: 'AAA.L',
  name: 'AAA',
  units: 1,
  acquired_date: '',
  market_value_gbp: 10,
  ...over,
});

const accounts = (...holdings: Holding[]): Account[] => [
  { account_type: 'ISA', currency: 'GBP', value_estimate_gbp: 0, holdings },
];

const quoted = holding({
  last_price_time: '2026-09-18T14:31:00Z',
  last_price_date: '2026-09-17',
});
const closed = holding({ ticker: 'BBB.L', last_price_date: '2026-09-16' });

describe('latestPriceTimes', () => {
  it('keeps the newest quote time and the newest unquoted close date', () => {
    const rows = accounts(
      quoted,
      holding({ last_price_time: '2026-09-18T09:00:00Z' }),
      closed,
      holding({ last_price_date: '2026-09-15' })
    );
    expect(latestPriceTimes(rows)).toEqual({
      quoteTime: '2026-09-18T14:31:00Z',
      closeDate: '2026-09-16',
    });
  });

  it('ignores cash, empty and unpriced holdings', () => {
    const later = { last_price_time: '2026-09-19T00:00:00Z' };
    const rows = accounts(
      holding({ ...later, ticker: 'CASH.GBP' }),
      holding({ ...later, units: 0 }),
      holding({ ...later, market_value_gbp: null })
    );
    expect(latestPriceTimes(rows)).toEqual({
      quoteTime: null,
      closeDate: null,
    });
  });
});

describe('PriceTimestamps', () => {
  const text = () => screen.getByTestId('price-timestamps').textContent;

  it('gives the quote date and time', () => {
    render(<PriceTimestamps accounts={accounts(quoted)} />);
    expect(text()).toBe(
      `Prices: stored, quoted ${formatQuoteTime('2026-09-18T14:31:00Z')}.`
    );
  });

  it('says a close-only figure is a stored closing price', () => {
    render(<PriceTimestamps accounts={accounts(closed)} />);
    expect(text()).toBe(
      `Prices: stored closing prices, latest dated ${formatCloseDate('2026-09-16')}.`
    );
  });

  it('gives both when some holdings have no quote', () => {
    render(<PriceTimestamps accounts={accounts(quoted, closed)} />);
    expect(text()).toContain(formatQuoteTime('2026-09-18T14:31:00Z'));
    expect(text()).toContain(formatCloseDate('2026-09-16'));
  });

  it('updates when the portfolio is re-fetched with newer prices', () => {
    const { rerender } = render(
      <PriceTimestamps accounts={accounts(closed)} />
    );
    rerender(<PriceTimestamps accounts={accounts(quoted)} />);
    expect(text()).toContain(formatQuoteTime('2026-09-18T14:31:00Z'));
    expect(text()).not.toContain(formatCloseDate('2026-09-16'));
  });

  it('adds when a live today change is from, in the same statement', () => {
    render(
      <PriceTimestamps
        accounts={accounts(closed)}
        liveTime="2026-09-18T14:31:00Z"
      />
    );
    expect(text()).toContain(formatCloseDate('2026-09-16'));
    expect(text()).toContain(
      `Today's change uses live quotes from ${formatQuoteTime('2026-09-18T14:31:00Z')}`
    );
  });

  it('renders nothing when no price is dated', () => {
    render(<PriceTimestamps accounts={accounts(holding({}))} />);
    expect(screen.queryByTestId('price-timestamps')).toBeNull();
  });
});

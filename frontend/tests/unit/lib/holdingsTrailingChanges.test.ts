import { describe, it, expect } from 'vitest';
import {
  combinedChangePct,
  dayChangePct,
  withTrailingChanges,
} from '@/lib/holdingsTrailingChanges';
import type { Holding, InstrumentSummary } from '@/types';

const lot = (over: Partial<Holding>): Holding =>
  ({
    ticker: 'AAA.L',
    name: 'Alpha',
    units: 1,
    market_value_gbp: 110,
    day_change_gbp: 10,
    ...over,
  }) as Holding;

const instrument = {
  ticker: 'AAA.L',
  change_7d_pct: 1,
  change_30d_pct: 2,
  change_90d_pct: 3,
  change_180d_pct: 4,
  change_1y_pct: null,
} as InstrumentSummary;

describe('trailing holding changes (#11628)', () => {
  it('derives the 1D change from the day change', () => {
    expect(dayChangePct(lot({}))).toBeCloseTo(10);
    expect(dayChangePct(lot({ day_change_gbp: null }))).toBeNull();
    expect(
      dayChangePct(lot({ market_value_gbp: 0, day_change_gbp: 0 }))
    ).toBeNull();
  });

  it('combines positions by their value at the window start', () => {
    const rows = [
      { market_value_gbp: 200, pct: 100 },
      { market_value_gbp: 100, pct: 0 },
      { market_value_gbp: 500, pct: null },
    ];
    // Started at 100 + 100, now 300; the unknown position is left out.
    expect(combinedChangePct(rows, (row) => row.pct)).toBeCloseTo(50);
    expect(combinedChangePct([rows[2]], (row) => row.pct)).toBeNull();
  });

  it('withholds a total that cannot weigh a total loss', () => {
    const lost = { market_value_gbp: 0, pct: -100 };
    const held = { market_value_gbp: 100, pct: 0 };
    expect(combinedChangePct([lost, held], (row) => row.pct)).toBeNull();
    expect(combinedChangePct([lost, lost], (row) => row.pct)).toBe(-100);
  });

  it('gives a rollup row the combined 1D of its lots and the instrument windows', () => {
    const lots = [lot({}), lot({ day_change_gbp: null })];
    const [row] = withTrailingChanges(
      [{ ticker: 'AAA.L', lot_count: 2 }],
      lots,
      [instrument]
    );
    expect(row.trailing_1d_pct).toBeCloseTo(10);
    expect(row.trailing_7d_pct).toBe(1);
    expect(row.trailing_30d_pct).toBe(2);
    expect(row.trailing_90d_pct).toBe(3);
    expect(row.trailing_180d_pct).toBe(4);
    expect(row.trailing_1y_pct).toBeNull();
  });

  it('keeps a lot row to its own day change, with no instrument figures', () => {
    const own = lot({ market_value_gbp: 90, day_change_gbp: -10 });
    const [row] = withTrailingChanges([own], [own, lot({})], []);
    expect(row.trailing_1d_pct).toBeCloseTo(-10);
    expect(row.trailing_180d_pct).toBeNull();
  });
});

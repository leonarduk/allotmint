import { describe, expect, it } from 'vitest';
import {
  holdingsFromAccounts,
  periodLabel,
  summariseDividends,
  totalReturnsFromAccounts,
  yieldsFromAccounts,
} from '@/lib/dividends';
import type { Account, Transaction } from '@/types';

const div = (overrides: Partial<Transaction>): Transaction => ({
  owner: 'alex',
  account: 'isa',
  type: 'DIVIDEND',
  currency: 'GBP',
  ...overrides,
});

const NOW = new Date('2026-10-07T12:00:00Z');

describe('periodLabel', () => {
  it('splits UK tax years on 6 April', () => {
    expect(periodLabel(new Date('2026-04-05T00:00:00Z'), 'taxYear')).toBe(
      '2025/26'
    );
    expect(periodLabel(new Date('2026-04-06T00:00:00Z'), 'taxYear')).toBe(
      '2026/27'
    );
    expect(periodLabel(new Date('1999-12-01T00:00:00Z'), 'taxYear')).toBe(
      '1999/00'
    );
  });

  it('labels calendar years and months', () => {
    expect(periodLabel(new Date('2026-03-09T00:00:00Z'), 'year')).toBe('2026');
    expect(periodLabel(new Date('2026-03-09T00:00:00Z'), 'month')).toBe(
      '2026-03'
    );
  });
});

describe('summariseDividends', () => {
  it('totals by period newest first, with a trailing-12-month figure', () => {
    const summary = summariseDividends(
      [
        div({ date: '2026-09-01', amount_minor: 1000, ticker: 'vwrl.l' }),
        div({ date: '2025-11-01', amount_minor: 500, ticker: 'VWRL.L' }),
        div({ date: '2024-05-01', amount_minor: 250 }),
      ],
      { period: 'year', now: NOW }
    );

    expect(summary.total).toEqual({ GBP: 17.5 });
    expect(summary.trailing12m).toEqual({ GBP: 15 });
    expect(
      summary.periods.map((p) => [p.period, p.amounts.GBP, p.payments])
    ).toEqual([
      ['2026', 10, 1],
      ['2025', 5, 1],
      ['2024', 2.5, 1],
    ]);
  });

  it('excludes payments exactly one year old from the trailing figure', () => {
    const summary = summariseDividends(
      [
        div({ date: '2025-10-07', amount_minor: 100 }),
        div({ date: '2025-10-08', amount_minor: 200 }),
      ],
      { period: 'year', now: NOW }
    );
    expect(summary.trailing12m).toEqual({ GBP: 2 });
  });

  it('never adds amounts in different currencies together', () => {
    const summary = summariseDividends(
      [
        div({ date: '2026-01-01', amount_minor: 1000, currency: 'GBP' }),
        div({ date: '2026-01-02', amount_minor: 300, currency: 'USD' }),
      ],
      { period: 'month', now: NOW }
    );
    expect(summary.total).toEqual({ GBP: 10, USD: 3 });
    expect(summary.periods[0].amounts).toEqual({ GBP: 10, USD: 3 });
  });

  it('keeps ticker-less payments in an unattributed row rather than dropping them', () => {
    const summary = summariseDividends(
      [
        div({ date: '2026-02-01', amount_minor: 400 }),
        div({ date: '2026-03-01', amount_minor: 600, ticker: 'ABC' }),
      ],
      { period: 'year', now: NOW }
    );
    expect(
      summary.holdings.map((h) => [h.ticker, h.total.GBP, h.lastPaid])
    ).toEqual([
      ['ABC', 6, '2026-03-01'],
      [null, 4, '2026-02-01'],
    ]);
  });

  it('lists held tickers with no dividend rows as having no history, not a zero amount', () => {
    const summary = summariseDividends(
      [div({ date: '2026-03-01', amount_minor: 600, ticker: 'ABC' })],
      {
        period: 'year',
        now: NOW,
        holdings: new Map([
          ['ABC', 'Abc plc'],
          ['XYZ', 'Xyz Growth'],
        ]),
      }
    );
    const xyz = summary.holdings.find((h) => h.ticker === 'XYZ');
    expect(xyz).toMatchObject({
      payments: 0,
      total: {},
      trailing12m: {},
      lastPaid: null,
    });
    expect(summary.holdings.find((h) => h.ticker === 'ABC')?.name).toBe(
      'Abc plc'
    );
    // Paying holdings sort ahead of those with no history.
    expect(summary.holdings.map((h) => h.ticker)).toEqual(['ABC', 'XYZ']);
  });

  it('skips rows with no amount and puts undated rows in a trailing bucket', () => {
    const summary = summariseDividends(
      [
        div({ date: null, amount_minor: 100 }),
        div({ date: '2026-01-01', amount_minor: null }),
      ],
      { period: 'year', now: NOW }
    );
    expect(summary.payments).toBe(1);
    expect(summary.skippedNoAmount).toBe(1);
    expect(summary.trailing12m).toEqual({});
    expect(summary.periods).toEqual([
      { period: '', amounts: { GBP: 1 }, payments: 1 },
    ]);
  });
});

describe('summariseDividends with booked income sweeps (#11086)', () => {
  const rows = [
    div({ date: '2026-08-10', amount_minor: 160815 }),
    div({
      date: '2026-07-16',
      ticker: 'SEGA.L',
      amount_minor: 49497,
      estimated: true,
      attribution_only: true,
    }),
    div({
      date: '2026-09-17',
      ticker: 'VHYL.L',
      amount_minor: 16444,
      estimated: true,
    }),
  ];

  it('keeps covered estimates out of every total, period and payment count', () => {
    const summary = summariseDividends(rows, { period: 'month', now: NOW });

    expect(summary.total).toEqual({ GBP: 1608.15 + 164.44 });
    expect(summary.trailing12m).toEqual({ GBP: 1608.15 + 164.44 });
    expect(summary.payments).toBe(2);
    expect(summary.attributionOnly).toBe(1);
    expect(summary.periods.map((p) => p.period)).toEqual([
      '2026-09',
      '2026-08',
    ]);
  });

  it('still attributes a covered estimate to its holding, marked as such', () => {
    const summary = summariseDividends(rows, { period: 'month', now: NOW });
    const sega = summary.holdings.find((h) => h.ticker === 'SEGA.L');
    const vhyl = summary.holdings.find((h) => h.ticker === 'VHYL.L');

    expect(sega?.total).toEqual({ GBP: 494.97 });
    expect(sega?.includesAttributionOnly).toBe(true);
    expect(vhyl?.includesAttributionOnly).toBe(false);
  });
});

describe('holdingsFromAccounts', () => {
  it('collects distinct upper-cased tickers across accounts, skipping cash', () => {
    const accounts = [
      { holdings: [{ ticker: 'abc', name: 'Abc plc' }] },
      {
        holdings: [
          { ticker: 'ABC', name: 'Other' },
          { ticker: 'XYZ', name: '' },
          { ticker: 'CASH.GBP', name: 'Cash (GBP)' },
          { ticker: 'MMF', name: 'Money fund', instrument_type: 'cash' },
        ],
      },
    ] as unknown as Account[];
    expect([...holdingsFromAccounts(accounts)]).toEqual([
      ['ABC', 'Abc plc'],
      ['XYZ', null],
    ]);
  });
});

describe('yieldsFromAccounts', () => {
  const account = (holdings: object[]) =>
    ({ account_type: 'isa', holdings }) as never;

  it('weights a ticker by market value across accounts', () => {
    const yields = yieldsFromAccounts([
      account([
        { ticker: 'a.l', market_value_gbp: 100, yield_pct: 8, income_gbp: 8 },
      ]),
      account([
        {
          ticker: 'A.L',
          market_value_gbp: 300,
          yield_pct: null,
          // Older income only: nothing in the window, but the value counts.
          income_gbp: 40,
          income_estimated: true,
        },
        // Income unknown: left out rather than counted as nothing.
        { ticker: 'A.L', market_value_gbp: 500, yield_pct: null },
        { ticker: 'B.L', market_value_gbp: 50, yield_pct: null, income_gbp: 0 },
      ]),
    ]);

    expect(yields.get('A.L')).toEqual({ pct: 2, estimated: true });
    expect(yields.has('B.L')).toBe(false);
  });

  it('weights by known-income value only', () => {
    const yields = yieldsFromAccounts([
      account([
        { ticker: 'A.L', market_value_gbp: 100, yield_pct: 8, income_gbp: 8 },
        { ticker: 'A.L', market_value_gbp: 400, yield_pct: null },
        { ticker: 'B.L', market_value_gbp: 400, yield_pct: null },
      ]),
    ]);

    // Counting the unknown 400 would report 1.6%, as if it paid nothing.
    expect(yields.get('A.L')?.pct).toBe(8);
    expect(yields.has('B.L')).toBe(false);
  });
});

describe('trailing income that cannot be established (#11513)', () => {
  const account = (holdings: object[]) =>
    ({ account_type: 'isa', holdings }) as never;
  const base = { market_value_gbp: 100, change_1y_gbp: 5, income_gbp: 0 };
  const accounts = [
    account([
      { ...base, ticker: 'NIL.L', trailing_income_unknown: false },
      { ...base, ticker: 'UNK.L', trailing_income_unknown: true },
      { ...base, ticker: 'MIX.L', yield_pct: 4 },
      { ...base, ticker: 'MIX.L', trailing_income_unknown: true },
    ]),
  ];

  it('has no total return, while a known non-payer keeps price change', () => {
    const returns = totalReturnsFromAccounts(accounts);
    expect([...returns.keys()]).toEqual(['NIL.L']);
    expect(returns.get('NIL.L')?.pct).toBeCloseTo((5 / 95) * 100);
  });

  it('treats a missing income figure as unknown whatever the flag says', () => {
    const returns = totalReturnsFromAccounts([
      account([
        {
          ...base,
          ticker: 'NOINC.L',
          income_gbp: null,
          trailing_income_unknown: false,
        },
      ]),
    ]);
    expect(returns.size).toBe(0);
  });

  it('leaves its value out of the pooled yield', () => {
    expect(yieldsFromAccounts(accounts).get('MIX.L')?.pct).toBeCloseTo(4);
  });
});

describe('totalReturnsFromAccounts', () => {
  const account = (holdings: object[]) =>
    ({ account_type: 'isa', holdings }) as never;

  it('pools price change and income over the starting value', () => {
    const returns = totalReturnsFromAccounts([
      account([
        {
          ticker: 'a.l',
          market_value_gbp: 110,
          change_1y_gbp: 10,
          yield_pct: 10,
          income_gbp: 11,
          income_estimated: true,
          days_held: 900,
        },
      ]),
      account([
        {
          ticker: 'A.L',
          market_value_gbp: 290,
          change_1y_gbp: -10,
          yield_pct: null,
          // Lifetime income, none of it in the window: adds nothing.
          income_gbp: 40,
          days_held: 100,
        },
        // A closed position does not hide the figure.
        { ticker: 'A.L', units: 0, market_value_gbp: 0 },
      ]),
    ]);

    // (10 + 11 - 10 + 0) / (100 + 300)
    expect(returns.get('A.L')?.pct).toBeCloseTo(2.75);
    expect(returns.get('A.L')).toMatchObject({
      estimated: true,
      partYear: true,
    });
  });

  it('gives no figure when any position in a ticker has unknown inputs', () => {
    const known = { market_value_gbp: 100, change_1y_gbp: 5, income_gbp: 0 };
    const returns = totalReturnsFromAccounts([
      account(
        ['NOINC.L', 'NOPX.L', 'NOVAL.L', 'NOSTART.L', 'OK.L'].map((ticker) => ({
          ...known,
          ticker,
        }))
      ),
      account([
        { ticker: 'NOINC.L', market_value_gbp: 500, change_1y_gbp: 50 },
        { ticker: 'NOPX.L', market_value_gbp: 50, income_gbp: 0 },
        { ticker: 'NOVAL.L', change_1y_gbp: 1, income_gbp: 0 },
        // No positive value at the start of the window to divide by.
        { ...known, ticker: 'NOSTART.L', change_1y_gbp: 100 },
      ]),
    ]);

    expect([...returns.keys()]).toEqual(['OK.L']);
  });
});

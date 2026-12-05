import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@/i18n';

vi.mock('@/api', async () => {
  const actual = await vi.importActual<typeof import('@/api')>('@/api');
  return {
    ...actual,
    getInstrumentDetail: vi.fn(() =>
      Promise.resolve({ mini: { 7: [], 30: [], 180: [] } })
    ),
    getGroupPortfolio: vi.fn(() =>
      Promise.resolve({
        name: 'Everyone',
        accounts: [
          {
            owner: 'a',
            account_type: 'isa',
            holdings: [
              { ticker: 'UP', name: 'UP', units: 1, market_value_gbp: 100 },
            ],
          },
        ],
      })
    ),
    getCachedGroupInstruments: vi.fn(() =>
      Promise.resolve([{ ticker: 'UP', change_180d_pct: 12.5 }])
    ),
  };
});

import { GroupPortfolioView } from '@/components/GroupPortfolioView';
import { HoldingsTable } from '@/components/HoldingsTable';
import {
  COLUMN_VISIBILITY_STORAGE_KEY,
  RELATIVE_VIEW_HIDDEN,
} from '@/lib/holdingsColumns';
import { toRollupRows, toScopedHoldingRows } from '@/lib/rollupAdapter';
import {
  TRAILING_CHANGE_COLUMNS,
  withTrailingChanges,
} from '@/lib/holdingsTrailingChanges';
import type { Account, Holding, InstrumentSummary } from '@/types';

const HEADERS = [
  '1D % change',
  '7D % change',
  '1M % change',
  '3M % change',
  '6M % change',
  '1Y % change',
];

const lot = (ticker: string, sector: string): Holding =>
  ({
    ticker,
    name: ticker,
    sector,
    units: 1,
    cost_basis_gbp: 50,
    market_value_gbp: 100,
    day_change_gbp: 0,
  }) as Holding;

const lots = [lot('UP', 'A'), lot('NONE', 'B'), lot('DOWN', 'C')];
const rows = withTrailingChanges(lots, lots, [
  { ticker: 'UP', change_180d_pct: 25 },
  { ticker: 'DOWN', change_180d_pct: -20 },
] as InstrumentSummary[]);

const renderTable = (props: object = {}) =>
  render(
    <MemoryRouter>
      <HoldingsTable holdings={rows} showTrailingChanges {...props} />
    </MemoryRouter>
  );

const tableRows = () => within(screen.getByRole('table')).getAllByRole('row');
const tickerOrder = () =>
  tableRows()
    .map((row) => row.textContent?.match(/UP|NONE|DOWN/)?.[0])
    .filter(Boolean);
const sixMonthHeader = () =>
  screen.getByRole('columnheader', { name: /6M % change/ });

describe('HoldingsTable trailing % change columns (#11628)', () => {
  beforeEach(() => localStorage.clear());

  it('offers six columns, off until chosen, and saves the choice', async () => {
    const { unmount } = renderTable();
    for (const header of HEADERS) {
      expect(screen.getByRole('checkbox', { name: header })).not.toBeChecked();
    }
    await userEvent.click(
      screen.getByRole('checkbox', { name: '6M % change' })
    );
    expect(sixMonthHeader()).toBeInTheDocument();
    expect(
      JSON.parse(localStorage.getItem(COLUMN_VISIBILITY_STORAGE_KEY)!).change_6m
    ).toBe(true);
    unmount();
    renderTable();
    expect(sixMonthHeader()).toBeInTheDocument();
  });

  it('is not offered where the rows carry no figures', () => {
    localStorage.setItem(
      COLUMN_VISIBILITY_STORAGE_KEY,
      JSON.stringify({ change_6m: true })
    );
    renderTable({ showTrailingChanges: false });
    expect(screen.queryByText('6M % change')).not.toBeInTheDocument();
  });

  it('keeps the columns in relative view, as they hold no money', () => {
    for (const { key } of TRAILING_CHANGE_COLUMNS) {
      expect(RELATIVE_VIEW_HIDDEN.has(key)).toBe(false);
    }
  });

  it.each(['flat', 'rollup'])(
    'shows a 1D change with the sign of the day change in %s rows',
    (mode) => {
      localStorage.setItem(
        COLUMN_VISIBILITY_STORAGE_KEY,
        JSON.stringify({ change_1d: true })
      );
      const scoped = toScopedHoldingRows([
        {
          owner: 'a',
          account_type: 'isa',
          holdings: [
            { ...lot('UP', 'A'), day_change_gbp: 20 },
            { ...lot('DOWN', 'C'), day_change_gbp: -20 },
          ],
        } as Account,
      ]);
      const shown = mode === 'flat' ? scoped : toRollupRows(scoped);
      renderTable({
        holdings: withTrailingChanges(shown, scoped, []),
        rollupMode: mode === 'rollup',
      });
      const rowFor = (ticker: string) =>
        tableRows().find((row) => row.textContent?.includes(ticker));
      expect(rowFor('UP')).toHaveTextContent('25.0%');
      expect(rowFor('DOWN')).toHaveTextContent('-16.7%');
    }
  );

  it('fills the instrument windows in the group view’s flat rows', async () => {
    localStorage.setItem(
      COLUMN_VISIBILITY_STORAGE_KEY,
      JSON.stringify({ change_6m: true })
    );
    render(
      <MemoryRouter>
        <GroupPortfolioView slug="all" />
      </MemoryRouter>
    );
    await userEvent.click(await screen.findByRole('radio', { name: 'Flat' }));
    expect(screen.getByRole('radio', { name: 'Flat' })).toBeChecked();
    expect((await screen.findAllByText('12.5%')).length).toBeGreaterThan(0);
  });

  it('only calls the longer windows unavailable for past dates', () => {
    localStorage.setItem(
      COLUMN_VISIBILITY_STORAGE_KEY,
      JSON.stringify({ change_1d: true, change_6m: true })
    );
    renderTable();
    const title = (name: RegExp) =>
      screen.getByRole('columnheader', { name }).getAttribute('title');
    expect(title(/1D % change/)).not.toMatch(/past dates/);
    expect(title(/6M % change/)).toMatch(/past dates/);
  });

  it('shows a dash for missing history and sorts it last both ways', async () => {
    localStorage.setItem(
      COLUMN_VISIBILITY_STORAGE_KEY,
      JSON.stringify({ change_6m: true })
    );
    renderTable();
    const missing = tableRows().find((row) =>
      row.textContent?.includes('NONE')
    );
    expect(missing).toHaveTextContent('—');
    await userEvent.click(sixMonthHeader());
    expect(tickerOrder()).toEqual(['DOWN', 'UP', 'NONE']);
    await userEvent.click(sixMonthHeader());
    expect(tickerOrder()).toEqual(['UP', 'DOWN', 'NONE']);
  });

  it('totals by start value and keeps every row the same width when grouped', async () => {
    localStorage.setItem(
      COLUMN_VISIBILITY_STORAGE_KEY,
      JSON.stringify({ change_6m: true, weight_pct: true })
    );
    renderTable({ groupingMode: 'sector' });
    await userEvent.click(sixMonthHeader());
    await userEvent.click(sixMonthHeader());
    const all = tableRows();
    // Groups A (+25%), C (-20%), then B with no figure.
    expect(all[1]).toHaveTextContent('25.0%');
    expect(all[2]).toHaveTextContent('-20.0%');
    expect(all[3]).toHaveTextContent('—');
    // Start value 80 + 125 = 205, now 200.
    expect(all.at(-1)).toHaveTextContent('-2.4%');
    const width = (row: HTMLElement) =>
      Array.from(row.children).reduce(
        (sum, cell) => sum + ((cell as HTMLTableCellElement).colSpan || 1),
        0
      );
    expect(new Set(all.map(width)).size).toBe(1);
  });
});

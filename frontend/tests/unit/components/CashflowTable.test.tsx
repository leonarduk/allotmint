import '@/setupTests';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { createInstance } from 'i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';

import en from '@/locales/en/translation.json';
import CashflowTable, { TABLE_ID } from '@/components/CashflowTable';
import { SHOW_TABLE_EVENT } from '@/components/ChartText';
import type { CashflowPerson, CashflowRow } from '@/utils/pensionCashflow';

const people = [
  { owner: 'alex', name: 'Alex', forecast: {} },
] as unknown as CashflowPerson[];

function renderWithI18n(ui: ReactElement) {
  const i18n = createInstance();
  i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
}

function rowsFrom(count: number, balanceAt = (_year: number) => 1000) {
  return Array.from({ length: count }, (_, i): CashflowRow => {
    const year = 2030 + i;
    return {
      year,
      people: [
        {
          age: 60 + i,
          income: 100,
          tax: 0,
          taxFreeDrawn: 0,
          taxableDrawn: 0,
          status: 'retired',
          potEmpty: false,
        },
      ],
      total: 100,
      lumpSum: 0,
      spending: 90,
      net: 10,
      balance: balanceAt(year),
      savingsUsed: 0,
      taxFreeDrawn: 0,
      taxableDrawn: 0,
      pensionPot: 0,
      pensionPots: [],
    } as CashflowRow;
  });
}

function renderTable(rows: CashflowRow[]) {
  renderWithI18n(
    <CashflowTable
      rows={rows}
      people={people}
      formatMoney={(value) => `£${value}`}
    />
  );
  return screen.getByRole('table');
}

const headings = (table: HTMLElement) =>
  within(table)
    .getAllByRole('columnheader')
    .map((cell) => cell.textContent);

const years = (table: HTMLElement) =>
  within(table)
    .getAllByRole('rowheader')
    .map((cell) => cell.textContent?.slice(0, 4));

function narrowScreen() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

describe('CashflowTable (#12125)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('starts with a compact column set and can show all columns', () => {
    const table = renderTable(rowsFrom(2));
    expect(headings(table)).toEqual([
      'Year',
      'Income after tax',
      'Spending',
      'Savings balance',
      'CSV',
    ]);
    const [year] = within(table).getAllByRole('rowheader');
    expect(year).toHaveTextContent('2030Age 60');

    fireEvent.click(screen.getByRole('button', { name: 'Show all columns' }));
    expect(headings(table)).toEqual([
      'Year',
      'Alex',
      'Lump sums',
      'Savings used',
      'Spending',
      'Net',
      'Savings balance',
      'Estate (estimate)',
      'Inheritance tax (estimate)',
      'CSV',
    ]);
    // The person's own cell gives the age now.
    expect(
      within(table).getByRole('rowheader', { name: '2030' })
    ).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Show fewer columns' }));
    expect(headings(table)).toHaveLength(5);
  });

  it('keeps the pension pot left in the compact set, as a household total', () => {
    const rows = rowsFrom(2).map((row) => ({
      ...row,
      pensionPot: 5000,
      pensionPots: [{ owner: 'alex', balance: 5000 }],
    }));
    const table = renderTable(rows);
    expect(headings(table)).toContain('Pension pot left');
    fireEvent.click(screen.getByRole('button', { name: 'Show all columns' }));
    // With one person the full set has it as their own column.
    expect(headings(table)).not.toContain('Pension pot left');
    expect(headings(table)).toContain("Alex's pension pot");
  });

  it('keeps the header row and the year column in view while scrolling', () => {
    const table = renderTable(rowsFrom(2));
    const [corner, ...others] = within(table).getAllByRole('columnheader');
    expect(corner).toHaveClass('sticky', 'top-0', 'left-0');
    for (const cell of others) expect(cell).toHaveClass('sticky', 'top-0');
    for (const cell of within(table).getAllByRole('rowheader')) {
      expect(cell).toHaveClass('sticky', 'left-0');
    }
  });

  it('shows every column and year when a chart asks for the table', () => {
    narrowScreen();
    const table = renderTable(rowsFrom(35));
    act(() => {
      document
        .getElementById(TABLE_ID)!
        .dispatchEvent(new CustomEvent(SHOW_TABLE_EVENT));
    });
    expect(headings(table)).toContain('Net');
    expect(years(table)).toHaveLength(35);
  });

  it('shows every year on a wide screen', () => {
    expect(years(renderTable(rowsFrom(35)))).toHaveLength(35);
  });

  it('shows at most ten rows on a narrow screen, each expandable', () => {
    narrowScreen();
    const table = renderTable(rowsFrom(35));
    expect(years(table)).toEqual([
      '2034',
      '2039',
      '2044',
      '2049',
      '2054',
      '2059',
      '2064',
    ]);

    const expand = screen.getByRole('button', { name: 'Show 2030 to 2033' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(expand);
    expect(years(table).slice(0, 5)).toEqual([
      '2030',
      '2031',
      '2032',
      '2033',
      '2034',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Hide 2030 to 2033' }));
    expect(years(table)).toHaveLength(7);
  });

  it('widens the bands so a long plan still fits in ten rows', () => {
    narrowScreen();
    expect(years(renderTable(rowsFrom(63)))).toHaveLength(9);
  });

  it('flags a shortfall hidden inside a closed band', () => {
    narrowScreen();
    renderTable(rowsFrom(12, (year) => (year === 2031 ? -50 : 1000)));
    expect(screen.getByText('Short in 2031')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show 2030 to 2033' }));
    expect(screen.queryByText('Short in 2031')).not.toBeInTheDocument();
  });
});

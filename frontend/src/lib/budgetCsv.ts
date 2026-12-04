import type { PensionExpenseItem } from '../api';
import { MAX_EXPENSE_ITEMS, type Budget } from '../utils/expenses';

/** Budget CSV columns, in the order the parser reads them. */
export const BUDGET_CSV_HEADERS = [
  'label',
  'amount',
  'frequency',
  'start_year',
  'end_year',
] as const;

//: The years the forecast settings accept for a line's start and end years.
const MIN_YEAR = 1900;
const MAX_YEAR = 2200;
const MAX_LABEL_LENGTH = 100;

/** Why a file could not be read as a budget; the caller names the row. */
export type BudgetCsvError =
  | { kind: 'empty' }
  | { kind: 'tooMany'; max: number }
  | { kind: 'name'; row: number }
  | { kind: 'amount'; row: number; value: string }
  | { kind: 'frequency'; row: number; value: string }
  | { kind: 'year'; row: number; value: string }
  | { kind: 'order'; row: number };

export type BudgetCsvResult =
  { ok: true; budget: Budget } | { ok: false; error: BudgetCsvError };

const escapeCell = (value: string | number | null | undefined): string => {
  const text = value == null ? '' : String(value);
  return `"${text.replaceAll('"', '""')}"`;
};

/**
 * The budget's lines, or one unnamed line for a budget saved as a single
 * monthly figure. The parser reads an unnamed line as that figure again, so a
 * total comes back as a total rather than as a line called "Total".
 */
function budgetRows(budget: Budget): string[][] {
  if (budget.expense_items?.length) {
    return budget.expense_items.map((item) => [
      item.label,
      String(item.amount),
      item.frequency,
      item.start_year == null ? '' : String(item.start_year),
      item.end_year == null ? '' : String(item.end_year),
    ]);
  }
  return budget.current_expenses_monthly == null
    ? []
    : [['', String(budget.current_expenses_monthly), 'monthly', '', '']];
}

export const buildBudgetCsv = (budget: Budget): string =>
  [
    BUDGET_CSV_HEADERS.join(','),
    ...budgetRows(budget).map((row) => row.map(escapeCell).join(',')),
  ].join('\r\n') + '\r\n';

const sanitizeFilenamePart = (value: string): string =>
  value.replaceAll(/[^a-zA-Z0-9_-]/g, '_');

export const downloadBudgetCsv = (budget: Budget, name: string): void => {
  const blob = new Blob([buildBudgetCsv(budget)], {
    type: 'text/csv;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${sanitizeFilenamePart(name)}-budget.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 250);
};

/** CSV rows, honouring quoted cells so a name may hold a comma. */
function parseRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\r') continue;
    else if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += char;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((value) => value.trim() !== ''));
}

// A header row is optional: exported files carry one, hand-written ones may not.
const isHeaderRow = (cells: string[]): boolean =>
  ['label', 'name'].includes((cells[0] ?? '').trim().toLowerCase());

const parseFrequency = (
  value: string
): PensionExpenseItem['frequency'] | null => {
  const text = value.trim().toLowerCase();
  if (text === '' || text === 'monthly' || text === 'month' || text === 'm') {
    return 'monthly';
  }
  if (['yearly', 'year', 'annual', 'annually', 'y', 'a'].includes(text)) {
    return 'yearly';
  }
  return null;
};

const parseAmount = (value: string | undefined): number | undefined => {
  const text = (value ?? '').trim();
  if (text === '') return undefined;
  const amount = Number(text);
  return Number.isFinite(amount) && amount >= 0 ? amount : undefined;
};

/** A year, `null` when left blank, or `undefined` when it is not a year. */
const parseYear = (value: string | undefined): number | null | undefined => {
  const text = (value ?? '').trim();
  if (text === '') return null;
  const year = Number(text);
  return Number.isInteger(year) && year >= MIN_YEAR && year <= MAX_YEAR
    ? year
    : undefined;
};

/** One named line, or the error that stops the whole file being imported. */
function parseItem(
  cells: string[],
  row: number
):
  | { ok: true; item: PensionExpenseItem }
  | { ok: false; error: BudgetCsvError } {
  const label = (cells[0] ?? '').trim();
  if (label === '' || label.length > MAX_LABEL_LENGTH) {
    return { ok: false, error: { kind: 'name', row } };
  }
  const amount = parseAmount(cells[1]);
  if (amount === undefined) {
    return {
      ok: false,
      error: { kind: 'amount', row, value: (cells[1] ?? '').trim() },
    };
  }
  const frequency = parseFrequency(cells[2] ?? '');
  if (!frequency) {
    return {
      ok: false,
      error: { kind: 'frequency', row, value: (cells[2] ?? '').trim() },
    };
  }
  const startYear = parseYear(cells[3]);
  const endYear = parseYear(cells[4]);
  if (startYear === undefined || endYear === undefined) {
    const bad = startYear === undefined ? cells[3] : cells[4];
    return { ok: false, error: { kind: 'year', row, value: bad.trim() } };
  }
  if (startYear != null && endYear != null && endYear < startYear) {
    return { ok: false, error: { kind: 'order', row } };
  }
  return {
    ok: true,
    item: {
      label,
      amount,
      frequency,
      start_year: startYear,
      end_year: endYear,
    },
  };
}

/**
 * A budget from a CSV written by :func:`buildBudgetCsv`. Every line is checked
 * before any is returned, so a bad file replaces nothing.
 */
export function parseBudgetCsv(text: string): BudgetCsvResult {
  const rows = parseRows(text);
  const dataRows =
    rows.length > 0 && isHeaderRow(rows[0]) ? rows.slice(1) : rows;
  if (dataRows.length === 0) return { ok: false, error: { kind: 'empty' } };
  if (dataRows.length > MAX_EXPENSE_ITEMS) {
    return { ok: false, error: { kind: 'tooMany', max: MAX_EXPENSE_ITEMS } };
  }

  // A lone unnamed line is the single monthly figure the form also accepts.
  if (dataRows.length === 1 && (dataRows[0][0] ?? '').trim() === '') {
    const amount = parseAmount(dataRows[0][1]);
    if (amount === undefined) {
      return {
        ok: false,
        error: { kind: 'amount', row: 1, value: (dataRows[0][1] ?? '').trim() },
      };
    }
    // The lines go, so a leftover total cannot outlive the file that replaced it.
    return {
      ok: true,
      budget: { current_expenses_monthly: amount, expense_items: undefined },
    };
  }

  const items: PensionExpenseItem[] = [];
  for (const [index, cells] of dataRows.entries()) {
    const parsed = parseItem(cells, index + 1);
    if (!parsed.ok) return parsed;
    items.push(parsed.item);
  }
  // Likewise the single figure goes: the imported lines are the budget now.
  return {
    ok: true,
    budget: { current_expenses_monthly: undefined, expense_items: items },
  };
}

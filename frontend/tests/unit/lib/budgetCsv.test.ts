import { describe, expect, it } from 'vitest';

import { buildBudgetCsv, parseBudgetCsv } from '@/lib/budgetCsv';

describe('buildBudgetCsv', () => {
  it('writes a header and one row per budget line', () => {
    const csv = buildBudgetCsv({
      expense_items: [
        { label: 'Rent', amount: 1200, frequency: 'monthly' },
        { label: 'Home insurance', amount: 300, frequency: 'yearly' },
      ],
    });

    expect(csv).toBe(
      [
        'label,amount,frequency,start_year,end_year',
        '"Rent","1200","monthly","",""',
        '"Home insurance","300","yearly","",""',
        '',
      ].join('\r\n')
    );
  });

  it('writes a budget saved as a single figure as one unnamed line', () => {
    const csv = buildBudgetCsv({ current_expenses_monthly: 2500 });

    expect(csv).toContain('"","2500","monthly","",""');
  });

  it('keeps a comma in a line name inside one cell', () => {
    const csv = buildBudgetCsv({
      expense_items: [
        { label: 'Gas, electric', amount: 180, frequency: 'monthly' },
      ],
    });

    expect(csv).toContain('"Gas, electric","180"');
  });
});

describe('parseBudgetCsv', () => {
  it('round-trips an exported budget', () => {
    const budget = {
      expense_items: [
        {
          label: 'Rent, flat 2',
          amount: 1200,
          frequency: 'monthly' as const,
          start_year: null,
          end_year: null,
        },
        {
          label: 'Mortgage',
          amount: 900,
          frequency: 'monthly' as const,
          start_year: 2026,
          end_year: 2051,
        },
      ],
    };

    const result = parseBudgetCsv(buildBudgetCsv(budget));

    expect(result).toEqual({ ok: true, budget });
  });

  it('reads a hand-written file without a header', () => {
    const result = parseBudgetCsv('Rent,1200,monthly\nHoliday,1200,yearly\n');

    expect(result).toStrictEqual({
      ok: true,
      budget: {
        current_expenses_monthly: undefined,
        expense_items: [
          {
            label: 'Rent',
            amount: 1200,
            frequency: 'monthly',
            start_year: null,
            end_year: null,
          },
          {
            label: 'Holiday',
            amount: 1200,
            frequency: 'yearly',
            start_year: null,
            end_year: null,
          },
        ],
      },
    });
  });

  it('reads a lone unnamed line as the single monthly figure', () => {
    const result = parseBudgetCsv(
      'label,amount,frequency,start_year,end_year\n,2500,,,\n'
    );

    // The single figure is cleared in the same patch, so an older total cannot
    // outlive the lines that replaced it.
    expect(result).toStrictEqual({
      ok: true,
      budget: { current_expenses_monthly: 2500, expense_items: undefined },
    });
  });

  it('rejects a file with no lines', () => {
    expect(
      parseBudgetCsv('label,amount,frequency,start_year,end_year\n')
    ).toEqual({
      ok: false,
      error: { kind: 'empty' },
    });
  });

  it('names the row with an amount it cannot read', () => {
    expect(parseBudgetCsv('Rent,1200\nGas,lots\n')).toEqual({
      ok: false,
      error: { kind: 'amount', row: 2, value: 'lots' },
    });
  });

  it('rejects a frequency it does not know', () => {
    expect(parseBudgetCsv('Rent,1200,weekly\n')).toEqual({
      ok: false,
      error: { kind: 'frequency', row: 1, value: 'weekly' },
    });
  });

  it('rejects a line that ends before it starts', () => {
    expect(parseBudgetCsv('Mortgage,900,monthly,2051,2026\n')).toEqual({
      ok: false,
      error: { kind: 'order', row: 1 },
    });
  });

  it('rejects a line without a name once there is more than one line', () => {
    expect(parseBudgetCsv(',2500,monthly\nRent,1200,monthly\n')).toEqual({
      ok: false,
      error: { kind: 'name', row: 1 },
    });
  });

  it('rejects a year outside the range the settings accept', () => {
    expect(parseBudgetCsv('Rent,1200,monthly,1800,\n')).toEqual({
      ok: false,
      error: { kind: 'year', row: 1, value: '1800' },
    });
  });

  it('rejects more lines than a budget can hold', () => {
    const rows = Array.from({ length: 51 }, (_, i) => `Line ${i},10,monthly`);

    expect(parseBudgetCsv(rows.join('\n'))).toEqual({
      ok: false,
      error: { kind: 'tooMany', max: 50 },
    });
  });
});

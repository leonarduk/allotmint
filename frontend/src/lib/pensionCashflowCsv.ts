import type { CashflowPerson, CashflowRow } from '../utils/pensionCashflow';

const escapeCell = (value: string | number | null | undefined): string => {
  const text = value == null ? '' : String(value);
  return `"${text.replaceAll('"', '""')}"`;
};

// The chart's figures come from the tax and drawdown model, so they carry
// pennies. Rounding them here would make the file disagree with the chart.
const money = (value: number | null | undefined): string =>
  value == null ? '' : value.toFixed(2);

/**
 * The chart's columns, so the file can be checked against what it plots: each
 * person's take-home income and the tax taken from it, then the household's
 * lump sums, savings drawn, spending and the balance that spending leaves.
 */
function headerFor(people: CashflowPerson[]): string[] {
  return [
    'year',
    ...people.flatMap((person) => [
      `${person.name} age`,
      `${person.name} status`,
      `${person.name} income`,
      `${person.name} tax`,
    ]),
    'lump_sums',
    'savings_used',
    'total_income',
    'spending',
    'net',
    'savings_balance',
    'pension_pot',
  ];
}

/**
 * The first chart on the Pension Forecast page, year by year, as CSV: the
 * take-home income each person draws, the spending it has to cover, and what
 * is left. Every row of the plan is included, whether or not the chart shows
 * a bar for it.
 */
export function buildCashflowCsv(
  rows: CashflowRow[],
  people: CashflowPerson[]
): string {
  const lines = [headerFor(people).map(escapeCell).join(',')];
  for (const row of rows) {
    const cells = [
      escapeCell(row.year),
      ...row.people.flatMap((entry) => [
        escapeCell(entry.age),
        escapeCell(entry.status),
        escapeCell(money(entry.income)),
        escapeCell(money(entry.tax)),
      ]),
      escapeCell(money(row.lumpSum)),
      escapeCell(money(row.savingsUsed)),
      escapeCell(money(row.total)),
      escapeCell(money(row.spending)),
      escapeCell(money(row.net)),
      escapeCell(money(row.balance)),
      escapeCell(money(row.pensionPot)),
    ];
    lines.push(cells.join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

export const downloadCashflowCsv = (
  rows: CashflowRow[],
  people: CashflowPerson[]
): void => {
  const first = rows[0]?.year;
  const last = rows[rows.length - 1]?.year;
  const range =
    first === undefined || last === undefined ? '' : `-${first}-${last}`;
  const blob = new Blob([buildCashflowCsv(rows, people)], {
    type: 'text/csv;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `pension-cashflow${range}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 250);
};

import {
  settledAmount,
  type CashflowLine,
  type CashflowPerson,
  type CashflowRow,
} from '../utils/pensionCashflow';
import { estateEstimate } from '../utils/inheritanceTax';

const escapeCell = (value: string | number | null | undefined): string => {
  const text = value == null ? '' : String(value);
  return `"${text.replaceAll('"', '""')}"`;
};

// The chart's figures come from the tax and drawdown model, so they carry
// pennies. Rounding them here would make the file disagree with the chart.
const money = (value: number | null | undefined): string =>
  value == null ? '' : value.toFixed(2);

const purchased = (row: CashflowRow): number =>
  (row.annuityPurchases ?? []).reduce((total, item) => total + item.price, 0);

/**
 * The prices every money column is in, so a file read outside the page still
 * says whether it is in today's money or nominal (#11816).
 */
export function priceBasisLabel(people: CashflowPerson[]): string {
  const inflation = people[0]?.forecast?.inflation_pct ?? 0;
  return inflation
    ? `today's money at ${inflation}% inflation`
    : 'nominal (no inflation)';
}

/** Which of the other-income columns a plan needs. */
type OtherColumns = { other: boolean; paidIn: boolean };

/**
 * The chart's columns, so the file can be checked against what it plots: each
 * person's take-home income and the tax taken from it, then the household's
 * lump sums, savings drawn, pension withdrawn tax-free and taxable, spending
 * and the balance that spending leaves.
 */
function headerFor(
  people: CashflowPerson[],
  annuities: boolean,
  growth: boolean,
  { other, paidIn }: OtherColumns
): string[] {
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
    'pension_tax_free',
    'pension_taxable',
    ...(other ? ['other_income'] : []),
    ...(paidIn ? ['pension_paid_in'] : []),
    ...(annuities ? ['annuity_income', 'annuity_purchase'] : []),
    'total_income',
    'spending',
    'net',
    ...(growth ? ['savings_growth'] : []),
    'savings_balance',
    'pension_pot',
    // Estimates only, from published allowances (#12097).
    'estate_estimate',
    'inheritance_tax_estimate',
    'price_basis',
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
  // Annuity columns appear only in a plan that has one.
  const annuities = rows.some((row) => row.annuityIncome || purchased(row));
  // Likewise growth, which explains a balance moving by more than `net`.
  const growth = rows.some((row) => row.savingsGrowth);
  const columns = {
    other: rows.some((row) => row.otherIncome),
    paidIn: rows.some((row) => row.potContributions),
  };
  const lines = [
    headerFor(people, annuities, growth, columns).map(escapeCell).join(','),
  ];
  const basis = priceBasisLabel(people);
  for (const row of rows) {
    const estate = estateEstimate(row, people.length);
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
      escapeCell(money(row.taxFreeDrawn)),
      escapeCell(money(row.taxableDrawn)),
      ...(columns.other ? [escapeCell(money(row.otherIncome ?? 0))] : []),
      ...(columns.paidIn
        ? [escapeCell(money(row.potContributions ?? 0))]
        : []),
      ...(annuities
        ? [
            escapeCell(money(row.annuityIncome ?? 0)),
            escapeCell(money(purchased(row))),
          ]
        : []),
      escapeCell(money(row.total)),
      escapeCell(money(row.spending)),
      escapeCell(money(settledAmount(row.net))),
      ...(growth ? [escapeCell(money(row.savingsGrowth ?? 0))] : []),
      escapeCell(money(settledAmount(row.balance))),
      escapeCell(money(row.pensionPot)),
      escapeCell(money(estate?.estate)),
      escapeCell(money(estate?.tax)),
      escapeCell(basis),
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
  download(
    buildCashflowCsv(rows, people),
    `pension-cashflow${range}.csv`
  );
};

const round2 = (value: number) => Math.round(value * 100) / 100;

const sum = (lines: CashflowLine[]) =>
  lines.reduce((total, line) => total + line.amount, 0);

/**
 * The most a file may be out by and still be put down to rounding. A budget's
 * monthly total is rounded to the penny before it is scaled by 12, which can
 * leave up to 6p, and each line is rounded to the penny too, up to half a penny
 * a line however many there are. Anything larger is a dropped or
 * mis-reconstructed item, not rounding.
 */
export const maxRoundingGbp = (lineCount: number): number =>
  0.06 + 0.005 * lineCount + 0.001;

/**
 * Each line to the penny, plus a line for any rounding residue, so the rows
 * add up to the figure the page plots. A residue beyond `maxRoundingGbp` is
 * not hidden in that line: it throws, so a dropped income item is visible.
 */
function reconcile(
  lines: CashflowLine[],
  target: number,
  direction: CashflowLine['direction'],
  year: number
): CashflowLine[] {
  const rounded = lines.map((line) => ({ ...line, amount: round2(line.amount) }));
  const residue = round2(target - sum(rounded));
  if (Math.abs(residue) > maxRoundingGbp(lines.length)) {
    throw new Error(
      `Cashflow CSV for ${year}: ${direction} lines are out by ` +
        `${residue.toFixed(2)} GBP, more than rounding can explain`
    );
  }
  return Math.abs(residue) >= 0.01
    ? [
        ...rounded,
        { direction, person: null, item: 'Rounding', amount: residue },
      ]
    : rounded;
}

/**
 * One year's money in and out, item by item, as CSV: the pay, State Pension,
 * each saved DB scheme, pot draw, tax and lump sums on one side, and each
 * budget line on the other, then the totals the page shows for that year.
 */
export function buildYearCsv(row: CashflowRow, basis?: string): string {
  const income = reconcile(
    row.lines.filter((line) => line.direction === 'income'),
    row.total + row.lumpSum,
    'income',
    row.year
  );
  const outgoing =
    row.spending === null
      ? []
      : reconcile(
          row.lines.filter((line) => line.direction === 'outgoing'),
          row.spending,
          'outgoing',
          row.year
        );
  const rows = [
    ['year', 'category', 'person', 'item', 'amount_gbp'],
    ...income.map((line) => [
      row.year,
      'income',
      line.person ?? '',
      line.item,
      money(line.amount),
    ]),
    ...outgoing.map((line) => [
      row.year,
      'outgoing',
      line.person ?? '',
      line.item,
      money(line.amount),
    ]),
    [row.year, 'summary', '', 'Total income', money(sum(income))],
    [
      row.year,
      'summary',
      '',
      'Total outgoings',
      row.spending === null ? '' : money(sum(outgoing)),
    ],
    [row.year, 'summary', '', 'Net', money(settledAmount(row.net))],
    [row.year, 'summary', '', 'Savings used', money(row.savingsUsed)],
    [
      row.year,
      'summary',
      '',
      'Pension withdrawn tax-free',
      money(row.taxFreeDrawn),
    ],
    [
      row.year,
      'summary',
      '',
      'Pension withdrawn taxable',
      money(row.taxableDrawn),
    ],
    ...(row.potContributions
      ? [
          [
            row.year,
            'summary',
            '',
            'Paid into pension from earnings',
            money(row.potContributions),
          ],
        ]
      : []),
    ...(purchased(row)
      ? [
          [
            row.year,
            'summary',
            '',
            'Annuity purchase price',
            money(purchased(row)),
          ],
        ]
      : []),
    ...(row.savingsGrowth
      ? [
          [
            row.year,
            'summary',
            '',
            'Savings growth',
            money(row.savingsGrowth),
          ],
        ]
      : []),
    [
      row.year,
      'summary',
      '',
      'Savings balance',
      money(settledAmount(row.balance)),
    ],
    [row.year, 'summary', '', 'Pension pot remaining', money(row.pensionPot)],
    ...(basis ? [[row.year, 'summary', '', 'Price basis', basis]] : []),
  ];
  return (
    rows.map((cells) => cells.map(escapeCell).join(',')).join('\r\n') + '\r\n'
  );
}

export const downloadYearCsv = (row: CashflowRow, basis?: string): void =>
  download(buildYearCsv(row, basis), `pension-cashflow-${row.year}.csv`);

/** The same download in a browser, shared by both files. */
function download(csv: string, filename: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 250);
}

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  maxRoundingGbp,
  buildCashflowCsv,
  buildYearCsv,
  downloadCashflowCsv,
  downloadYearCsv,
  priceBasisLabel,
} from '@/lib/pensionCashflowCsv';
import { takeHomePay } from '@/utils/takeHomePay';
import {
  buildCashflow,
  type CashflowPerson,
  type CashflowRow,
} from '@/utils/pensionCashflow';

function person(name: string): CashflowPerson {
  return { owner: name.toLowerCase(), name } as unknown as CashflowPerson;
}

function row(overrides: Partial<CashflowRow> = {}): CashflowRow {
  return {
    year: 2026,
    people: [
      { age: 60, income: 24000.5, tax: 0, taxFreeDrawn: 0, taxableDrawn: 0, status: 'retired', potEmpty: false },
    ],
    total: 24000.5,
    lumpSum: 0,
    spending: 30000,
    net: -5999.5,
    balance: 50000,
    savingsUsed: 5999.5,
    taxFreeDrawn: 0,
    taxableDrawn: 0,
    pensionPot: 100000,
    pensionPots: [{ owner: 'alex', balance: 100000 }],
    gap: -5999.5,
    survivor: false,
    emptied: [],
    lines: [],
    ...overrides,
  };
}

describe('buildCashflowCsv', () => {
  it('writes the chart columns with one row per year', () => {
    const csv = buildCashflowCsv([row()], [person('Alex')]);

    expect(csv).toBe(
      [
        '"year","Alex age","Alex status","Alex income","Alex tax","lump_sums",' +
          '"savings_used","pension_tax_free","pension_taxable","total_income",' +
          '"spending","net","savings_balance","pension_pot","estate_estimate",' +
          '"inheritance_tax_estimate","price_basis"',
        '"2026","60","retired","24000.50","0.00","0.00","5999.50","0.00","0.00",' +
          '"24000.50","30000.00","-5999.50","50000.00","100000.00","50000.00",' +
          '"0.00","nominal (no inflation)"',
        '',
      ].join('\r\n')
    );
  });

  it('gives each person their own age, income and tax columns', () => {
    const csv = buildCashflowCsv(
      [
        row({
          people: [
            { age: 60, income: 1000, tax: 100, status: 'retired', potEmpty: false },
            { age: 58, income: 2000, tax: 200, status: 'working', potEmpty: false },
          ],
          total: 3000,
        }),
      ],
      [person('Alex'), person('Beth')]
    );

    expect(csv).toContain('"Alex age","Alex status","Alex income","Alex tax"');
    expect(csv).toContain('"Beth age","Beth status","Beth income","Beth tax"');
    expect(csv).toContain('"60","retired","1000.00","100.00"');
    expect(csv).toContain('"58","working","2000.00","200.00"');
  });

  it('leaves spending, net and the balance blank while they are unknown', () => {
    const csv = buildCashflowCsv(
      [row({ spending: null, net: null, balance: null, gap: null })],
      [person('Alex')]
    );

    expect(csv).toContain(
      '"5999.50","0.00","0.00","24000.50","","","","100000.00","","",' +
        '"nominal (no inflation)"'
    );
  });

  it('writes nil, not -0.00, for a net and balance within rounding of zero (#12068)', () => {
    const nearNil = row({ net: -0.001, balance: -0.01 });

    expect(buildCashflowCsv([nearNil], [person('Alex')])).toContain(
      '"30000.00","0.00","0.00","100000.00"'
    );
    const year = buildYearCsv(itemisedRow({ net: -0.001, balance: -0.01 }));
    expect(year).toContain('"Net","0.00"');
    expect(year).toContain('"Savings balance","0.00"');
  });

  it('keeps a real shortfall negative (#12068)', () => {
    const short = row({ balance: -5 });

    expect(buildCashflowCsv([short], [person('Alex')])).toContain('"-5.00"');
    expect(buildYearCsv(itemisedRow({ balance: -5 }))).toContain(
      '"Savings balance","-5.00"'
    );
  });

  it('adds the estimated estate and inheritance tax, pots counted from 2027 (#12097)', () => {
    const before = buildCashflowCsv(
      [row({ year: 2026, balance: 300000, pensionPot: 200000 })],
      [person('Alex')]
    );
    const after = buildCashflowCsv(
      [row({ year: 2027, balance: 300000, pensionPot: 200000 })],
      [person('Alex')]
    );

    expect(before).toContain('"200000.00","300000.00","0.00","nominal');
    // 500,000 less one 325,000 nil-rate band, at 40%.
    expect(after).toContain('"200000.00","500000.00","70000.00","nominal');
  });

  it('keeps a comma in a name inside one cell', () => {
    const csv = buildCashflowCsv([row()], [person('Alex, Jr')]);

    expect(csv).toContain('"Alex, Jr age"');
  });
});

describe('downloadCashflowCsv', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('downloads the years covered by the chart as one file', async () => {
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:cashflow');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      function (this: HTMLAnchorElement) {
        clicked.push(this);
      }
    );

    const rows = [row(), row({ year: 2027 })];
    downloadCashflowCsv(rows, [person('Alex')]);

    expect(clicked).toHaveLength(1);
    expect(clicked[0].download).toBe('pension-cashflow-2026-2027.csv');
  });
});

function itemisedRow(overrides: Partial<CashflowRow> = {}): CashflowRow {
  return row({
    year: 2040,
    total: 19492.75,
    lumpSum: 0,
    spending: 15840,
    net: 3652.75,
    balance: 50000,
    savingsUsed: 0,
    lines: [
      {
        direction: 'income',
        person: 'Alex',
        item: 'State Pension',
        amount: 11502.35,
      },
      {
        direction: 'income',
        person: 'Alex',
        item: 'DB pension - NHS 1995',
        amount: 6840,
      },
      {
        direction: 'income',
        person: 'Alex',
        item: 'DB pension - Aviva',
        amount: 2150.4,
      },
      {
        direction: 'income',
        person: 'Alex',
        item: 'Income tax on pensions',
        amount: -1000,
      },
      { direction: 'outgoing', person: null, item: 'Mortgage', amount: 9600 },
      { direction: 'outgoing', person: null, item: 'Groceries', amount: 6240 },
    ],
    ...overrides,
  });
}

/** The cells of every line, which are all quoted and hold no quotes here. */
const cellsOf = (csv: string) =>
  csv
    .trimEnd()
    .split('\r\n')
    .map((line) => line.slice(1, -1).split('","'));

describe('price basis', () => {
  const real = (inflation: number) =>
    ({
      owner: 'alex',
      name: 'Alex',
      forecast: { inflation_pct: inflation },
    }) as unknown as CashflowPerson;

  it('names todays money and the inflation in the whole-plan file', () => {
    const csv = buildCashflowCsv([row()], [real(2)]);
    expect(csv).toContain('"price_basis"');
    expect(csv).toContain("\"today's money at 2% inflation\"");
    expect(priceBasisLabel([real(0)])).toBe('nominal (no inflation)');
  });

  it('adds a price basis line to a year file when given one', () => {
    expect(buildYearCsv(itemisedRow(), priceBasisLabel([real(2.5)]))).toContain(
      "\"summary\",\"\",\"Price basis\",\"today's money at 2.5% inflation\""
    );
    expect(buildYearCsv(itemisedRow())).not.toContain('Price basis');
  });
});

describe('buildYearCsv', () => {
  it('lists every income and outgoing item under the year', () => {
    expect(buildYearCsv(itemisedRow())).toBe(
      [
        '"year","category","person","item","amount_gbp"',
        '"2040","income","Alex","State Pension","11502.35"',
        '"2040","income","Alex","DB pension - NHS 1995","6840.00"',
        '"2040","income","Alex","DB pension - Aviva","2150.40"',
        '"2040","income","Alex","Income tax on pensions","-1000.00"',
        '"2040","outgoing","","Mortgage","9600.00"',
        '"2040","outgoing","","Groceries","6240.00"',
        '"2040","summary","","Total income","19492.75"',
        '"2040","summary","","Total outgoings","15840.00"',
        '"2040","summary","","Net","3652.75"',
        '"2040","summary","","Savings used","0.00"',
        '"2040","summary","","Pension withdrawn tax-free","0.00"',
        '"2040","summary","","Pension withdrawn taxable","0.00"',
        '"2040","summary","","Savings balance","50000.00"',
        '"2040","summary","","Pension pot remaining","100000.00"',
        '',
      ].join('\r\n')
    );
  });

  it('shows the pennies the monthly budget rounding leaves behind', () => {
    const csv = buildYearCsv(itemisedRow({ spending: 15840.05 }));

    expect(cellsOf(csv)).toContainEqual([
      '2040',
      'outgoing',
      '',
      'Rounding',
      '0.05',
    ]);
    expect(cellsOf(csv)).toContainEqual([
      '2040',
      'summary',
      '',
      'Total outgoings',
      '15840.05',
    ]);
  });

  it('leaves the outgoings and net blank while spending is unknown', () => {
    const csv = buildYearCsv(
      itemisedRow({
        spending: null,
        net: null,
        balance: null,
        lines: itemisedRow().lines.filter(
          (line) => line.direction === 'income'
        ),
      })
    );

    expect(csv).not.toContain('"outgoing"');
    expect(csv).toContain('"2040","summary","","Total outgoings",""');
    expect(csv).toContain('"2040","summary","","Net",""');
  });
});

/** A retiree whose forecast splits State Pension from defined benefit income. */
function retiree(): CashflowPerson {
  const forecast = Array.from({ length: 30 }, (_, i) => ({
    age: 66 + i,
    income: 18000,
    state_pension_income: 12000,
    defined_benefit_income: 6000,
  }));
  return {
    owner: 'alex',
    name: 'Alex',
    contributionAnnual: 0,
    pensionMethod: 'net_pay',
    forecast: {
      dob: '1960-06-15',
      retirement_age: 60,
      current_age: 66,
      forecast,
      projected_pot_gbp: 100000,
      pension_pot_gbp: 0,
      earliest_retirement_age: null,
      retirement_income_breakdown: { defined_contribution_annual: 5000 },
    },
    dbPensions: [
      { name: 'NHS 1995', annual_income_gbp: 4200, normal_retirement_age: 60 },
      {
        name: 'Aviva ex-employer',
        annual_income_gbp: 1800,
        normal_retirement_age: 60,
      },
    ],
  };
}

const itemisedBudget = {
  expense_items: [
    {
      label: 'Mortgage',
      amount: 800,
      frequency: 'monthly' as const,
      end_year: 2028,
    },
    { label: 'Groceries', amount: 500, frequency: 'monthly' as const },
  ],
};

const itemisedRows = buildCashflow([retiree()], 24000, 2026, itemisedBudget);
const rowIn = (year: number) => itemisedRows.find((r) => r.year === year)!;

describe('a year of an itemised plan', () => {
  it('names each saved DB pension on its own line', () => {
    const csv = buildYearCsv(rowIn(2026));

    expect(csv).toContain('"Alex","DB pension - NHS 1995","4200.00"');
    expect(csv).toContain('"Alex","DB pension - Aviva ex-employer","1800.00"');
  });

  it('keeps the budget lines after retirement instead of one figure', () => {
    const csv = buildYearCsv(rowIn(2026));

    expect(csv).not.toContain('Retirement spending');
    expect(csv).toContain('"outgoing","","Mortgage","9600.00"');
    expect(csv).toContain('"outgoing","","Groceries","6000.00"');
  });

  it('drops a budget line from the year it has ended', () => {
    const csv = buildYearCsv(rowIn(2029));

    expect(csv).not.toContain('Mortgage');
    expect(csv).toContain('"outgoing","","Groceries","6000.00"');
  });

  it('adds up to the totals the page shows', () => {
    const cells = cellsOf(buildYearCsv(rowIn(2026)));
    const total = (category: string) =>
      cells
        .filter((cell) => cell[1] === category)
        .reduce((sum, cell) => sum + Number(cell[4]), 0);
    const summary = (item: string) =>
      cells.find((cell) => cell[1] === 'summary' && cell[3] === item)?.[4];

    expect(total('income')).toBeCloseTo(Number(summary('Total income')), 2);
    expect(total('outgoing')).toBeCloseTo(Number(summary('Total outgoings')), 2);
    expect(total('income') - total('outgoing')).toBeCloseTo(
      Number(summary('Net')),
      2
    );
  });
});

/** Someone still working in 2026: a fixed salary, contribution and budget. */
function worker(): CashflowPerson {
  const forecast = Array.from({ length: 20 }, (_, i) => ({
    age: 50 + i,
    income: 0,
    state_pension_income: 0,
    defined_benefit_income: 0,
  }));
  return {
    owner: 'alex',
    name: 'Alex',
    salaryGross: 60000,
    contributionAnnual: 3000,
    pensionMethod: 'net_pay',
    forecast: {
      dob: '1976-06-15',
      retirement_age: 65,
      current_age: 50,
      state_pension_age: 67,
      forecast,
      projected_pot_gbp: 100000,
      pension_pot_gbp: 0,
      earliest_retirement_age: null,
      retirement_income_breakdown: { defined_contribution_annual: 0 },
    },
  } as unknown as CashflowPerson;
}

describe('a working year', () => {
  const [working] = buildCashflow([worker()], 24000, 2026, {
    expense_items: [
      { label: 'Mortgage', amount: 900, frequency: 'monthly' as const },
      { label: 'Groceries', amount: 450, frequency: 'monthly' as const },
    ],
  });
  const cells = cellsOf(buildYearCsv(working));
  const amount = (item: string) =>
    Number(cells.find((cell) => cell[3] === item)?.[4]);
  const total = (category: string) =>
    cells
      .filter((cell) => cell[1] === category)
      .reduce((sum, cell) => sum + Number(cell[4]), 0);
  const summary = (item: string) =>
    Number(cells.find((cell) => cell[1] === 'summary' && cell[3] === item)?.[4]);

  it('itemises the salary, contribution, PAYE and National Insurance', () => {
    expect(working.people[0].status).toBe('working');
    for (const item of [
      'Salary gross',
      'Pension contribution',
      'Income tax on salary',
      'National Insurance',
    ]) {
      expect(cells.some((cell) => cell[3] === item)).toBe(true);
    }
    expect(amount('Salary gross')).toBe(60000);
    expect(amount('Pension contribution')).toBe(-3000);
    expect(amount('Income tax on salary')).toBeLessThan(0);
    expect(amount('National Insurance')).toBeLessThan(0);
  });

  it('nets the salary lines to the take-home the page uses', () => {
    const takeHome = takeHomePay({
      gross: 60000,
      contribution: 3000,
      method: 'net_pay',
      paysNationalInsurance: true,
      year: 2026,
    }).takeHome;
    const net =
      amount('Salary gross') +
      amount('Pension contribution') +
      amount('Income tax on salary') +
      amount('National Insurance');

    expect(net).toBeCloseTo(takeHome, 1);
    expect(working.people[0].income).toBeCloseTo(takeHome, 6);
  });

  it('adds up to the totals the page shows', () => {
    expect(total('income')).toBeCloseTo(working.total + working.lumpSum, 2);
    expect(total('income')).toBeCloseTo(summary('Total income'), 2);
    expect(total('outgoing')).toBeCloseTo(working.spending!, 2);
    expect(total('outgoing')).toBeCloseTo(summary('Total outgoings'), 2);
  });
});

describe('reconciling a year with its lines', () => {
  it('absorbs a sub-penny residue in a Rounding line', () => {
    const cells = cellsOf(buildYearCsv(itemisedRow({ spending: 15840.06 })));

    expect(cells).toContainEqual(['2040', 'outgoing', '', 'Rounding', '0.06']);
  });

  it('absorbs a residue of exactly the limit and throws just past it', () => {
    const spendingAt = (residue: number) =>
      itemisedRow({ spending: 15840 + residue });

    // The row has two outgoing lines, so the limit is 7.1p.
    const limit = Math.floor(maxRoundingGbp(2) * 100) / 100;

    expect(() => buildYearCsv(spendingAt(limit))).not.toThrow();
    expect(() => buildYearCsv(spendingAt(limit + 0.01))).toThrow(
      /outgoing lines are out by/
    );
  });

  it('keeps many odd yearly budget items within the rounding limit', () => {
    const items = Array.from({ length: 60 }, (_, i) => ({
      label: `Yearly ${i}`,
      amount: 100.37 + i * 13.113,
      frequency: 'yearly' as const,
    }));
    const rows = buildCashflow([worker()], 24000, 2026, {
      expense_items: items,
    });

    for (const year of rows) {
      expect(() => buildYearCsv(year)).not.toThrow();
    }
  });

  it('throws instead of hiding a dropped income item in Rounding', () => {
    expect(() => buildYearCsv(itemisedRow({ total: 19492.75 + 500 }))).toThrow(
      /2040: income lines are out by 500\.00/
    );
  });

  it('throws when the outgoings are out by more than rounding', () => {
    expect(() => buildYearCsv(itemisedRow({ spending: 15840 + 25 }))).toThrow(
      /2040: outgoing lines are out by 25\.00/
    );
  });
});

describe('downloadYearCsv', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('downloads the year as its own file', () => {
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:year');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      function (this: HTMLAnchorElement) {
        clicked.push(this);
      }
    );

    downloadYearCsv(itemisedRow());

    expect(clicked).toHaveLength(1);
    expect(clicked[0].download).toBe('pension-cashflow-2040.csv');
  });
});

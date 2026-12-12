import '@/setupTests';
import { savingsVerdictText } from '@/lib/savingsVerdictText';
import { planRows } from '@/utils/savedPlan';
import { fireEvent, render, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { I18nextProvider, useTranslation, initReactI18next } from 'react-i18next';
import { createInstance } from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import en from '@/locales/en/translation.json';
import CombinedPensionCashflow, {
  CashflowTooltip,
  YearAgeTick,
} from '@/components/CombinedPensionCashflow';
import { DEFAULT_DRAWDOWN, type Drawdown } from '@/utils/drawdown';
import { TAX_RULES, TAX_RULES_TAX_YEAR } from '@/utils/taxRules.generated';
import type { Budget } from '@/utils/expenses';
import { buildCashflowCsv } from '@/lib/pensionCashflowCsv';
import { buildCashflow, type CashflowPerson } from '@/utils/pensionCashflow';
import { chartPoints } from '@/utils/pensionCashflowChart';

type PersonOptions = {
  owner?: string;
  name?: string;
  /** First age in the forecast series; every later age is included up to now. */
  currentAge?: number;
  retirementAge?: number;
  lastAge?: number;
  pot?: number;
  drawdown?: number;
  salary?: number;
};

function person({
  owner = 'alex',
  name = 'Alex',
  currentAge = 60,
  retirementAge = 60,
  lastAge = 90,
  pot = 100000,
  drawdown = 5000,
  salary,
}: PersonOptions = {}): CashflowPerson {
  return {
    owner,
    name,
    salaryGross: salary,
    contributionAnnual: 0,
    pensionMethod: 'net_pay',
    forecast: {
      dob: `${2026 - currentAge}-06-15`,
      retirement_age: retirementAge,
      current_age: currentAge,
      state_pension_age: 67,
      projected_pot_gbp: pot,
      pension_pot_gbp: 0,
      earliest_retirement_age: null,
      investment_growth_pct: 3,
      inflation_pct: 2,
      retirement_income_breakdown: { defined_contribution_annual: drawdown },
      forecast: Array.from({ length: lastAge - currentAge + 1 }, (_, i) => ({
        age: currentAge + i,
        income: 0,
      })),
    },
  } as unknown as CashflowPerson;
}

function renderWithI18n(ui: ReactElement) {
  const i18n = createInstance();
  i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
}

/** The verdict the plan status shows for these rows; not repeated here (#12186). */
function VerdictLine(plan: Parameters<typeof planRows>[0]) {
  const { t } = useTranslation();
  const rows = planRows(plan, new Date()).rows;
  return (
    <p data-testid="verdict-line">
      {savingsVerdictText(t, rows, plan.people, (v) => `£${v.toFixed(2)}`)}
    </p>
  );
}

function cashflowText(
  people: CashflowPerson[],
  {
    targetAnnual = 30000,
    currentMonthly,
    budget,
    startingSavings = 0,
  }: {
    targetAnnual?: number;
    /** Shorthand for a budget with only the single monthly figure. */
    currentMonthly?: number;
    /** The household budget, whose lines can end in a year. */
    budget?: Budget;
    startingSavings?: number;
  } = {}
) {
  const plan = {
    people,
    targetAnnual,
    budget:
      budget ??
      (currentMonthly === undefined
        ? undefined
        : { current_expenses_monthly: currentMonthly }),
    isas: { total: startingSavings },
    drawdown: DEFAULT_DRAWDOWN,
  };
  const { container } = renderWithI18n(
    <>
    <VerdictLine {...plan} />
    <CombinedPensionCashflow
      people={people}
      targetAnnual={targetAnnual}
      budget={
        budget ??
        (currentMonthly === undefined
          ? undefined
          : { current_expenses_monthly: currentMonthly })
      }
      isas={{ total: startingSavings }}
      formatMoney={(value) => `£${value.toFixed(2)}`}
    />
    </>
  );
  return container.textContent ?? '';
}

describe('CombinedPensionCashflow', () => {
  it('states the tax-free and price-basis assumptions by the verdicts', () => {
    const text = cashflowText([person()]);
    expect(text).toContain('25% of each draw from your own pot tax-free');
    expect(text).toContain("in today's money at 2% inflation");
    expect(text).toContain('£268275.00 lump sum allowance');
  });

  describe('drawdown rules in the notes (#11960)', () => {
    const notesText = (drawdown: Partial<Drawdown>) =>
      renderWithI18n(
        <CombinedPensionCashflow
          people={[person()]}
          targetAnnual={30000}
          isas={{ total: 0 }}
          drawdown={{ ...DEFAULT_DRAWDOWN, ...drawdown }}
          formatMoney={(value) => `£${value.toFixed(2)}`}
        />
      ).container.textContent ?? '';
    const orderRules = {
      savings: 'Order: savings pay the shortfall',
      allowance: 'up to the £12570.00 personal allowance first',
      basicNeeded: 'as far as spending needs after tax',
      basicSave: 'whether or not spending needs it. Any surplus',
    };

    it.each([
      ['savings', { order: 'savings_first' }],
      ['allowance', { order: 'allowance_first' }],
      ['basicNeeded', { order: 'basic_rate_first' }],
      ['basicSave', { order: 'basic_rate_first', bandSurplus: 'save' }],
    ] as const)('describes only the %s order', (name, settings) => {
      const text = notesText(settings);
      expect(text).not.toContain('replaces');
      expect(text).not.toContain('drawn down before the pots');
      expect(text.match(/Order: /g)).toHaveLength(1);
      for (const [other, rule] of Object.entries(orderRules)) {
        if (other === name) expect(text).toContain(rule);
        else expect(text).not.toContain(rule);
      }
    });

    it('describes only 25% of each draw when tax-free cash comes that way', () => {
      const text = notesText({ taxFreeCash: 'with_withdrawals' });
      expect(text).toContain('25% of each is tax-free');
      expect(text).toContain('25% of each draw from your own pot tax-free');
      expect(text).not.toContain('yearly instalments');
    });

    it('describes only the instalments when tax-free cash is staged', () => {
      const text = notesText({ taxFreeCash: 'staged', taxFreeYears: 5 });
      expect(text).toContain('paid in 5 equal yearly instalments');
      expect(text).toContain('tax-free cash taken in yearly instalments');
      expect(text).not.toContain('25% of each is tax-free');
      expect(text).not.toContain('25% of each draw');
      expect(text).not.toContain('replaces');
    });
  });

  // #12130: one headed group per topic, one line per assumption.
  it('lists the assumptions under five headings', () => {
    const { getByTestId, getByRole } = renderWithI18n(
      <CombinedPensionCashflow
        people={[person()]}
        targetAnnual={30000}
        isas={{ total: 0 }}
        formatMoney={(value) => `£${value.toFixed(2)}`}
      />
    );
    expect(
      getByRole('heading', { name: 'What the cashflow assumes' })
    ).toBeInTheDocument();
    // Exact counts, so a line cannot be dropped unnoticed.
    const groups = [
      ['moneyValues', 'Money values', 'at 2% a year inflation', 7],
      ['tax', 'Tax', `${TAX_RULES_TAX_YEAR} rates for England`, 7],
      [
        'tax',
        'Tax',
        `From ${TAX_RULES.sacrificeNiCapFromYear.value} only £${TAX_RULES.sacrificeNiCapGbp.value.toFixed(2)} a year of salary sacrifice`,
        7,
      ],
      ['withdrawalOrder', 'Withdrawal order', 'Order: savings pay', 2],
      [
        'planEnds',
        'When one plan ends',
        `ended before age ${TAX_RULES.inheritedTaxedFromAge.value}`,
        3,
      ],
      ['notModelled', 'Not modelled', 'Real pay rises are not modelled.', 1],
    ] as const;
    for (const [id, heading, line, count] of groups) {
      const group = getByTestId(`assumptions-${id}`);
      expect(group.querySelector('h4')).toHaveTextContent(heading);
      expect(group.querySelectorAll('li')).toHaveLength(count);
      // 14 px: readable on a phone.
      expect(group.closest('section')).toHaveClass('text-sm');
      expect(group).toHaveTextContent(line);
    }
    expect(getByTestId('assumptions-moneyValues')).toHaveTextContent(
      'then retirement spending of £30000.00 a year'
    );
    expect(getByTestId('assumptions-withdrawalOrder')).toHaveTextContent(
      'Change it under “How you take your pension”.'
    );
  });

  it('says which income figures are before and after tax (#11964)', () => {
    const text = cashflowText([
      person(),
      person({ owner: 'beth', name: 'Beth' }),
    ]);
    expect(text).toContain('(before tax)');
    expect(text).toContain('These are before-tax amounts');
    expect(text).toContain('Income broken down by source is before tax.');
    expect(text).toContain('cashflow table is after estimated income tax');
  });

  // #11955: today's total is not where itemised retirement spending starts.
  it('does not say itemised retirement spending starts at the total', () => {
    const text = cashflowText([person({ currentAge: 55 })], {
      targetAnnual: 18000,
      budget: {
        expense_items: [
          { label: 'Rent', amount: 1000, frequency: 'monthly' },
          {
            label: 'Loan',
            amount: 500,
            frequency: 'monthly',
            end_year: new Date().getFullYear() + 1,
          },
        ],
      },
    });
    expect(text).not.toContain('starts at');
    expect(text).not.toContain('retirement spending of');
    expect(text).toContain(
      "Today's budget, with every line counted, comes to £18000.00 a year"
    );
  });

  it('keeps pence on recorded figures when projections are rounded (#12129)', () => {
    const { container } = renderWithI18n(
      <CombinedPensionCashflow
        people={[person()]}
        targetAnnual={24000.75}
        isas={{ total: 12345.67 }}
        formatMoney={(value) => `£${value.toFixed(0)}`}
        formatExact={(value) => `£${value.toFixed(2)}`}
      />
    );

    expect(container.textContent).toContain(
      'Savings balance starts from £12345.67'
    );
    expect(container.textContent).toContain(
      'then retirement spending of £24000.75 a year.'
    );
  });

  it('states the retirement spending figure when there are no budget lines', () => {
    const text = cashflowText([person()], {
      targetAnnual: 24000,
      currentMonthly: 2500,
    });
    expect(text).toContain('then retirement spending of £24000.00 a year.');
  });

  it('shows the pension pot and savings left by year', () => {
    const text = cashflowText([person()], {
      targetAnnual: 30000,
      startingSavings: 50000,
    });
    expect(text).toContain('Pension pots and savings left');
    expect(text).toContain("Alex's pension pot");
    expect(text).toContain('Savings left');
  });

  it("stacks each owner's pension pot separately", () => {
    const text = cashflowText([
      person(),
      person({ owner: 'sam', name: 'Sam', pot: 200000 }),
    ]);
    expect(text).toContain("Alex's pension pot");
    expect(text).toContain("Sam's pension pot");
  });

  it("shows each owner's State Pension amount and start age", () => {
    const alex = person();
    alex.forecast.state_pension_annual = 12548;
    alex.forecast.state_pension_age = 67;
    const sam = person({ owner: 'sam', name: 'Sam' });
    sam.forecast.state_pension_annual = 12548;
    sam.forecast.state_pension_age = 68;
    const text = cashflowText([alex, sam]);
    expect(text).toContain('State Pension £12548.00 a year from age 67');
    expect(text).toContain('State Pension £12548.00 a year from age 68');
  });

  it('offers a download for each year in the table', () => {
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:year');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      clicked.push(this);
    });

    const { getByRole } = renderWithI18n(
      <CombinedPensionCashflow
        people={[person()]}
        targetAnnual={30000}
        isas={{ total: 0 }}
        formatMoney={(value) => `£${value.toFixed(2)}`}
      />
    );

    fireEvent.click(
      getByRole('button', {
        name: /download 2026 income and outgoings as csv/i,
      })
    );

    expect(clicked[0]?.download).toBe('pension-cashflow-2026.csv');
    vi.restoreAllMocks();
  });

  it('lists every defined benefit scheme with its own start age', () => {
    const sam = person({ owner: 'sam', name: 'Sam' });
    sam.dbPensions = [
      { name: 'Scheme A', annual_income_gbp: 6800, normal_retirement_age: 60 },
      { name: 'Scheme B', annual_income_gbp: 4300, normal_retirement_age: 68 },
    ];
    const text = cashflowText([sam]);
    expect(text).toContain('DB pension Scheme A: £6800.00 a year from age 60');
    expect(text).toContain('DB pension Scheme B: £4300.00 a year from age 68');
  });

  it('picks the solo verdict when one person is short after tax', () => {
    const text = cashflowText([person()], { targetAnnual: 30000 });
    expect(text).toContain('once retired, income after tax is');
    expect(text).toContain('short of your target of');
  });

  it('picks the working verdict while one of a couple still works', () => {
    const text = cashflowText(
      [
        person(),
        person({
          owner: 'beth',
          name: 'Beth',
          retirementAge: 75,
          salary: 30000,
        }),
      ],
      { currentMonthly: 2000 }
    );
    expect(text).toContain('still working, combined income after tax is');
  });

  it('picks the survivor verdict once a plan has ended', () => {
    const text = cashflowText(
      [person({ lastAge: 61 }), person({ owner: 'beth', name: 'Beth' })],
      { targetAnnual: 30000 }
    );
    expect(text).toContain('after the plan for Alex ends');
    expect(text).toContain('two thirds of the household figure');
  });

  it('says when income cannot be compared with spending', () => {
    // A retiree and someone still working with no salary or current expenses.
    const text = cashflowText([
      person({ drawdown: 0 }),
      person({ owner: 'beth', name: 'Beth', retirementAge: 75 }),
    ]);
    expect(text).toContain('Enter the missing salary or current expenses');
  });

  describe('severity of the notes (#12126)', () => {
    const notes = (level: string) =>
      Array.from(
        document.querySelectorAll(`[data-level="${level}"]`),
        (node) => node.textContent ?? ''
      );
    const emptied = () => [person({ pot: 20000, drawdown: 50000 })];

    it('shows a pot emptied while the plan lasts as information', () => {
      // The withdrawal order uses up a small pot while the partner's pot and
      // income cover the spending.
      renderWithI18n(
        <CombinedPensionCashflow
          people={[
            ...emptied(),
            person({ owner: 'beth', name: 'Beth', pot: 2000000 }),
          ]}
          targetAnnual={20000}
          isas={{ total: 0 }}
          drawdown={{ ...DEFAULT_DRAWDOWN, order: 'allowance_first' }}
          formatMoney={(value) => `£${value.toFixed(2)}`}
        />
      );
      expect(notes('info')).toEqual([
        expect.stringMatching(
          /^Information: The pension pot of Alex is fully drawn in \d{4}, as the withdrawal order plans/
        ),
      ]);
      expect(notes('problem')).toEqual([]);
      expect(document.querySelector('[role="alert"]')).toBeNull();
    });

    it('does not call an emptied pot planned when the balance is unknown', () => {
      // Beth still works with no salary or current spending recorded.
      cashflowText([
        ...emptied(),
        person({ owner: 'beth', name: 'Beth', retirementAge: 75 }),
      ]);
      expect(notes('check')).toEqual(
        expect.arrayContaining([
          expect.stringContaining('The pension pot of Alex runs out in'),
          expect.stringContaining('The savings balance is not shown from'),
        ])
      );
      expect(notes('info')).toEqual([]);
      expect(notes('problem')).toEqual([]);
    });

    it('keeps uncovered spending as the only alert', () => {
      cashflowText(emptied());
      const alerts = document.querySelectorAll('[role="alert"]');
      expect(alerts).toHaveLength(1);
      expect(alerts[0].getAttribute('data-level')).toBe('problem');
      expect(alerts[0].textContent).toContain('Problem:');
      expect(notes('check')).toEqual([
        expect.stringContaining('The pension pot of Alex runs out in'),
      ]);
      expect(notes('info')).toEqual([]);
    });
  });

  // #11569: with no budget the working years had no spending to compare with,
  // which looked like a complete plan.
  it('warns when no budget is saved', () => {
    const text = cashflowText([person()], { budget: {} });
    expect(text).toContain('No budget saved, so spending is unknown');
  });

  it('warns when the savings balance goes below zero', () => {
    const text = cashflowText([person({ drawdown: 5000 })], {
      targetAnnual: 60000,
    });
    expect(text).toContain('The savings balance falls below zero in');
  });

  it('treats a balance within rounding of zero as nil, not a shortfall (#12068)', () => {
    const people = [person({ drawdown: 5000 })];
    const base = buildCashflow(
      people,
      60000,
      new Date().getFullYear(),
      undefined,
      0,
      { today: new Date(), drawdown: DEFAULT_DRAWDOWN }
    );
    // Savings that leave the third year a penny short.
    const startingSavings = -base[2].balance! - 0.01;
    const { container, getByTestId, getByRole } = renderWithI18n(
      <>
        <CombinedPensionCashflow
        people={people}
        targetAnnual={60000}
        isas={{ total: startingSavings }}
        formatMoney={(value) => `£${value.toFixed(2)}`}
      />
        <VerdictLine drawdown={DEFAULT_DRAWDOWN}
        people={people}
        targetAnnual={60000}
        isas={{ total: startingSavings }}
      />
      </>
    );
    const cell = getByRole('rowheader', {
      name: new RegExp(`^${base[2].year}`),
    })
      .closest('tr')!
      .querySelector('td.font-semibold')!;
    expect(cell.textContent).toBe('£0.00');
    expect(cell.className).not.toContain('text-red-600');
    const short = getByRole('rowheader', {
      name: new RegExp(`^${base[3].year}`),
    })
      .closest('tr')!
      .querySelector('td.font-semibold')!;
    expect(short.textContent).toContain('£-');
    expect(short.className).toContain('text-red-600');
    const runOut = base[3].year;
    expect(getByTestId('verdict-line').textContent).toContain(`${runOut}`);
    expect(container.textContent).toContain(
      `The savings balance falls below zero in ${runOut}`
    );
    expect(container.textContent).not.toContain(
      `The savings balance falls below zero in ${base[2].year}`
    );
  });

  it('warns when the savings balance cannot be worked out', () => {
    const text = cashflowText(
      [person({ drawdown: 0 }), person({ owner: 'beth', retirementAge: 75 })],
      {}
    );
    expect(text).toContain('The savings balance is not shown from');
  });

  // The chart is the page's first graph, so its year-by-year figures need to
  // leave the page for them to be checked line by line.
  it('downloads the charted years as a CSV', () => {
    const createObjectURL = vi.fn(() => 'blob:cashflow');
    vi.spyOn(URL, 'createObjectURL').mockImplementation(createObjectURL);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      downloads.push(this.download);
    });
    const { getByRole } = renderWithI18n(
      <CombinedPensionCashflow
        people={[person()]}
        targetAnnual={30000}
        budget={{ current_expenses_monthly: 2000 }}
        isas={{ total: 0 }}
        formatMoney={(value) => `£${value.toFixed(2)}`}
      />
    );

    fireEvent.click(getByRole('button', { name: 'Download year-by-year CSV' }));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(downloads[0]).toMatch(/^pension-cashflow-\d{4}-\d{4}\.csv$/);
  });
});

// #11586: the chart plotted the year, so a bar labelled with a name said
// nothing about the age that income was being received at.
describe('CombinedPensionCashflow chart ages', () => {
  const people = [
    person({ currentAge: 60 }),
    person({ owner: 'beth', name: 'Beth', currentAge: 58 }),
  ];
  const rows = buildCashflow(people, 30000, 2026, undefined, 0);

  it("carries each row's own age for the charted year", () => {
    const points = chartPoints(rows, people);
    expect(points[0].year).toBe(rows[0].year);
    expect(points[0].people.map(({ name, age }) => [name, age])).toEqual([
      ['Alex', 60],
      ['Beth', 58],
    ]);
    expect(points[1].people.map(({ age }) => age)).toEqual([61, 59]);
  });

  it('names every person with their age in that year in the tooltip', () => {
    const points = chartPoints(rows, people);
    const { container } = renderWithI18n(
      <CashflowTooltip
        active
        label={points[0].year}
        points={points}
        formatMoney={(value) => `£${value.toFixed(0)}`}
      />
    );
    const text = container.textContent ?? '';
    expect(text).toContain('Alex (age 60)');
    expect(text).toContain('Beth (age 58)');
  });

  it('shows nothing when the tooltip is not hovering a year', () => {
    const { container } = renderWithI18n(
      <CashflowTooltip
        points={chartPoints(rows, people)}
        formatMoney={(value) => `£${value.toFixed(0)}`}
      />
    );
    expect(container.textContent).toBe('');
  });
});

// #11588: the tick is the only thing that makes ages readable without hovering.
describe('YearAgeTick', () => {
  const couple = [
    person({ currentAge: 60 }),
    person({ owner: 'beth', name: 'Beth', currentAge: 58 }),
  ];
  const points = chartPoints(
    buildCashflow(couple, 30000, 2026, undefined, 0),
    couple
  );
  const agesByYear = new Map(
    points.map((point) => [
      point.year,
      point.people.map((p) => p.age).join(' · '),
    ])
  );

  function tickTexts(year: number) {
    const { container } = render(
      <svg>
        <YearAgeTick
          x={10}
          y={20}
          payload={{ value: year }}
          agesByYear={agesByYear}
        />
      </svg>
    );
    return Array.from(container.querySelectorAll('text')).map(
      (node) => node.textContent
    );
  }

  it('renders the year with every household member age joined beneath it', () => {
    expect(tickTexts(points[0].year)).toEqual([
      String(points[0].year),
      '60 · 58',
    ]);
  });

  it("uses the ages of the tick's own year", () => {
    expect(tickTexts(points[1].year)).toEqual([
      String(points[1].year),
      '61 · 59',
    ]);
  });
});

// #11589: one person means no legend-order caption and a single age per tick.
describe('CombinedPensionCashflow single-person household', () => {
  const solo = [person({ currentAge: 60 })];
  const rows = buildCashflow(solo, 30000, 2026, undefined, 0);
  const points = chartPoints(rows, solo);
  const caption = 'Ages under each year are in the legend order.';

  it('names the person, age and income in the tooltip', () => {
    const { container } = renderWithI18n(
      <CashflowTooltip
        active
        label={points[0].year}
        points={points}
        formatMoney={(value) => `£${value.toFixed(0)}`}
      />
    );
    const text = container.textContent ?? '';
    expect(text).toContain('Alex (age 60)');
    expect(text).toContain(`£${points[0].people[0].income.toFixed(0)}`);
    expect(text).not.toContain('Beth');
  });

  it('shows the year and the single age on the tick for each year', () => {
    const agesByYear = new Map(
      points.map((point) => [point.year, String(point.people[0].age)])
    );
    [0, 1].forEach((i) => {
      const { container } = render(
        <svg>
          <YearAgeTick
            payload={{ value: points[i].year }}
            agesByYear={agesByYear}
          />
        </svg>
      );
      const texts = Array.from(container.querySelectorAll('text')).map(
        (node) => node.textContent
      );
      expect(texts).toEqual([String(points[i].year), String(60 + i)]);
    });
  });

  it('omits the ages-under-years caption for one person but not for two', () => {
    expect(cashflowText(solo)).not.toContain(caption);
    expect(
      cashflowText([...solo, person({ owner: 'beth', name: 'Beth' })])
    ).toContain(caption);
  });

  describe('savings verdict (#11869)', () => {
    it('gives the end figure, leaving the working to the plan status', () => {
      const text = cashflowText([person({ drawdown: 30000 })], {
        currentMonthly: 1000,
        startingSavings: 500000,
        targetAnnual: 6000,
      });
      expect(text).toContain('the money lasts to');
      expect(text).toContain('is left.');
      expect(text).not.toContain('lowest point');
      // The plan status explains the verdict it states (#12186).
      expect(
        within(document.body).queryByTestId('savings-verdict-working')
      ).toBeNull();
      expect(text).not.toContain('Without the expected lump sums');
    });

    it('says when the savings run out', () => {
      const text = cashflowText([person({ pot: 0, drawdown: 0 })], {
        currentMonthly: 5000,
        startingSavings: 10000,
        targetAnnual: 60000,
      });
      expect(text).toContain('the savings run out in');
    });

    it('repeats the statement without the expected lump sums', () => {
      const withLump = person({ pot: 0, drawdown: 0 });
      withLump.lumpSums = [
        { year: new Date().getFullYear(), amount: 200000, label: 'Gift' },
      ];
      const text = cashflowText([withLump], {
        currentMonthly: 4000,
        startingSavings: 10000,
        targetAnnual: 48000,
      });
      expect(text).toContain('Without the expected lump sums: On these');
      expect(text).toContain('the savings run out in');
    });

    it('keeps it to one sentence when the savings run out either way (#12185)', () => {
      const withLump = person({ pot: 0, drawdown: 0 });
      withLump.lumpSums = [{ year: 2050, amount: 3000000, label: 'Gift' }];
      const text = cashflowText([withLump], {
        currentMonthly: 4000,
        startingSavings: 10000,
        targetAnnual: 48000,
      });
      expect(text).toMatch(
        /Without the expected lump sums the savings run out in \d{4}, with about £[\d.]+ left at the end instead of £[\d.]+\./
      );
      expect(text).not.toContain('Without the expected lump sums:');
    });
  });

  describe('verdict retirement ages (#11946)', () => {
    const verdictAges = (people: CashflowPerson[]) => {
      const { container } = renderWithI18n(
        <CombinedPensionCashflow
          people={people}
          targetAnnual={6000}
          budget={{ current_expenses_monthly: 1000 }}
          isas={{ total: 500000 }}
          formatMoney={(value) => `£${value.toFixed(2)}`}
        />
      );
      return container.querySelector(
        '[data-testid="savings-verdict"] [data-testid="verdict-retirement-ages"]'
      )?.textContent;
    };

    it('names the one retirement age the verdict assumes', () => {
      expect(verdictAges([person({ retirementAge: 63, salary: 40000 })])).toBe(
        'This verdict assumes retirement at age 63.'
      );
    });

    it("names each person's retirement age", () => {
      expect(
        verdictAges([
          person({ retirementAge: 63, salary: 40000 }),
          person({
            owner: 'beth',
            name: 'Beth',
            retirementAge: 66,
            salary: 40000,
          }),
        ])
      ).toBe('This verdict assumes these retirement ages: Alex 63, Beth 66.');
    });
  });

  describe('no-margin verdict wording (#11938)', () => {
    // Fix the clock so the first year is a whole year and the totals are exact.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const saver = () => person({ pot: 0, drawdown: 0, lastAge: 62 });
    const run = (startingSavings: number) =>
      cashflowText([saver()], {
        currentMonthly: 1000,
        startingSavings,
        targetAnnual: 12000,
      });

    it('says little or no margin, not simply "last", when the lowest balance is a sliver', () => {
      const text = run(36500);
      expect(text).toContain('with little or no margin');
      expect(text).not.toContain('the money lasts to');
    });

    it('shows a lowest balance just below zero as £0.00, never negative', () => {
      const text = run(35999.96);
      expect(text).toContain('with little or no margin');
      expect(text).toContain('£0.00 in savings');
      expect(text).not.toMatch(/(-£|£-)[\d.]+ in savings/);
    });

    it('still says the money lasts when there is a comfortable margin', () => {
      const text = run(90000);
      expect(text).toContain('the money lasts to');
      expect(text).not.toContain('little or no margin');
    });

    // #12119: savings reach zero in year one, and the pot pays from then on.
    describe('savings used up with pension pots remaining (#12119)', () => {
      const pensioner = () => person({ pot: 500000, drawdown: 0, lastAge: 62 });
      const options = {
        currentMonthly: 1000,
        startingSavings: 6000,
        targetAnnual: 12000,
      };

      const planRows = (
        who: CashflowPerson,
        { targetAnnual, currentMonthly, startingSavings }: typeof options
      ) =>
        buildCashflow(
          [who],
          targetAnnual,
          2026,
          currentMonthly,
          startingSavings,
          { today: new Date(), drawdown: DEFAULT_DRAWDOWN }
        );

      it('names what is left and does not claim there is no margin', () => {
        const rows = planRows(pensioner(), options);
        const last = rows[rows.length - 1];
        expect(last.balance).toBeCloseTo(0, 0);
        expect(last.pensionPot).toBeGreaterThan(100000);

        const text = cashflowText([pensioner()], options);
        expect(text).not.toContain('little or no margin');
        expect(text).toContain(
          'savings are used up at the end of 2026 and pensions pay the rest.'
        );
        // One figure in the headline; the split is in the working (#12184).
        expect(text).toContain(`£${last.pensionPot.toFixed(2)} is left.`);
        expect(text).not.toContain('pension pots (before any tax)');
      });

      it('names the pots still held when the savings run out', () => {
        // Retired at 60, but the pot is locked until 65, so the savings go first.
        const early = person({ pot: 500000, drawdown: 0, lastAge: 70 });
        early.forecast.pension_access_age = 65;
        const text = cashflowText([early], options);
        expect(text).toContain('the savings run out in');
        expect(text).toMatch(/Pension pots still hold £[\d.]+ at the end of/);
      });

      // The full column set, which the compact default (#12125) leaves out.
      const tableOf = (who: CashflowPerson[]) => {
        const { container, getByRole } = renderWithI18n(
          <CombinedPensionCashflow
            people={who}
            targetAnnual={options.targetAnnual}
            budget={{ current_expenses_monthly: options.currentMonthly }}
            isas={{ total: options.startingSavings }}
            formatMoney={(value) => `£${value.toFixed(2)}`}
          />
        );
        fireEvent.click(getByRole('button', { name: 'Show all columns' }));
        return container;
      };

      it("shows one person's pot left once in the cashflow table", () => {
        const rows = planRows(pensioner(), options);
        const container = tableOf([pensioner()]);
        expect(container.textContent).not.toContain('Pension pot left');
        expect(container.querySelector('tbody tr')?.textContent).toContain(
          `£${rows[0].pensionPot.toFixed(2)}`
        );
      });

      it("adds a total pot left beside a couple's own pots", () => {
        const sam = { ...pensioner(), owner: 'sam', name: 'Sam' };
        const container = tableOf([pensioner(), sam]);
        const headings = [...container.querySelectorAll('thead th')].map(
          (cell) => cell.textContent
        );
        expect(headings).toContain('Pension pot left');
        const [first] = buildCashflow(
          [pensioner(), sam],
          options.targetAnnual,
          2026,
          options.currentMonthly,
          options.startingSavings,
          { today: new Date(), drawdown: DEFAULT_DRAWDOWN }
        );
        const cells = [
          ...container.querySelectorAll('tbody tr:first-child td'),
        ];
        expect(
          cells[headings.indexOf('Pension pot left') - 1]?.textContent
        ).toBe(`£${first.pensionPot.toFixed(2)}`);
      });
    });
  });

  describe('lump-sum dependency line (#11914)', () => {
    const options = {
      currentMonthly: 4000,
      startingSavings: 10000,
      targetAnnual: 48000,
    };

    it('shows nothing when no lump sums are entered', () => {
      const text = cashflowText([person({ pot: 0, drawdown: 0 })], options);
      expect(text).not.toContain('relies on');
    });

    it('states both end figures when the money lasts either way (#12185)', () => {
      const rich = person({ drawdown: 30000 });
      rich.lumpSums = [{ year: 2030, amount: 1000, label: 'Gift' }];
      const text = cashflowText([rich], {
        currentMonthly: 1000,
        startingSavings: 500000,
        targetAnnual: 6000,
      });
      const [, amount, instead] =
        text.match(
          /Without the expected lump sums the money lasts, with about £([\d.]+) left at the end instead of £([\d.]+)\./
        ) ?? [];
      expect(Number(amount)).toBeLessThan(Number(instead));
      // One sentence, not a second full verdict.
      expect(text).not.toContain('Without the expected lump sums:');
      expect(text).not.toContain('no worse');
      expect(text).not.toContain('relies on');
    });

    it('says nothing when the end figure is the same without them', () => {
      const rich = person({ drawdown: 30000 });
      rich.lumpSums = [
        { year: new Date().getFullYear() - 20, amount: 5000, label: 'Past' },
      ];
      const text = cashflowText([rich], {
        currentMonthly: 1000,
        startingSavings: 500000,
        targetAnnual: 6000,
      });
      expect(text).not.toContain('Without the expected lump sums');
    });

    it('names the dependency when the savings only last with the lump sums', () => {
      const thisYear = new Date().getFullYear();
      const essential = person({ pot: 0, drawdown: 0 });
      essential.lumpSums = [
        { year: thisYear, amount: 1200000, label: 'Gift' },
        { year: thisYear + 1, amount: 300000, label: 'Sale' },
        { year: thisYear, amount: 0, label: 'Placeholder' },
        { year: thisYear - 20, amount: 5000, label: 'Past' },
      ];
      const { container } = renderWithI18n(
        <CombinedPensionCashflow
          people={[essential]}
          targetAnnual={options.targetAnnual}
          budget={{ current_expenses_monthly: options.currentMonthly }}
          isas={{ total: options.startingSavings }}
          formatMoney={(value) => `£${value.toFixed(2)}`}
        />
      );
      const line = container.querySelector('[data-testid="lump-sum-reliance"]');
      expect(line?.querySelector('a')?.getAttribute('href')).toBe(
        '#lump-sum-without'
      );
      expect(container.querySelector('#lump-sum-without')).not.toBeNull();
      expect(line?.textContent).toMatch(
        /relies on 2 expected lump sums; without them the savings run out in \d{4}\./
      );
    });
  });
});

describe('CombinedPensionCashflow chart legend (#12014)', () => {
  const alex = () => person({ currentAge: 55 });
  const beth = () => person({ owner: 'beth', name: 'Beth', currentAge: 51 });

  // The ages under each year follow the order of `people`, viewed owner first.
  it.each([
    ['Alex', 'Beth'],
    ['Beth', 'Alex'],
  ])('lists %s then %s, as their ages are listed', async (first, second) => {
    const people = first === 'Alex' ? [alex(), beth()] : [beth(), alex()];
    const { container } = renderWithI18n(
      <CombinedPensionCashflow
        people={people}
        targetAnnual={30000}
        isas={{ total: 0 }}
        formatMoney={(value) => `£${value.toFixed(2)}`}
      />
    );
    await waitFor(() => {
      const chart = container.querySelector('.recharts-legend-wrapper')!;
      const items = chart.querySelectorAll('.recharts-legend-item-text');
      expect([...items].map((item) => item.textContent)).toEqual([
        first,
        second,
        'Lump sums',
        'Savings used',
        'Spending',
      ]);
    });
  });
});

describe('CombinedPensionCashflow wording (#12013, #12018)', () => {
  const budget: Budget = {
    expense_items: [
      { label: 'Food', amount: 600.25, frequency: 'monthly' },
      { label: 'School', amount: 100, frequency: 'monthly', start_year: 2100 },
    ],
  };

  it('quotes every budget line for a year to the penny', () => {
    const text = cashflowText([person()], { targetAnnual: 8400, budget });
    expect(text).toContain('every line counted, comes to £8403.00 a year');
  });

  it('quotes lines that add up to nothing as nothing, not the target', () => {
    const text = cashflowText([person()], {
      targetAnnual: 8400,
      budget: {
        expense_items: [{ label: 'Food', amount: 0, frequency: 'monthly' }],
      },
    });
    expect(text).toContain('every line counted, comes to £0.00 a year');
  });

  it('states the whole-year simplifications', () => {
    const text = cashflowText([person()], { budget });
    expect(text).toContain('Whole years are counted');
    expect(text).toContain('except this year');
    expect(text).not.toContain('whole calendar years');
  });
});

describe('savings growth (#12057)', () => {
  // Retired on £1,000 a year of spending against £10,000 of savings, no pot.
  const saver = () => [person({ pot: 0, drawdown: 0, lastAge: 62 })];
  const rowsAt = (savingsGrowthPct?: number, startingSavings = 10000) =>
    buildCashflow(saver(), 1000, 2026, undefined, startingSavings, {
      savingsGrowthPct,
    });

  it('keeps savings flat unless a rate is chosen', () => {
    expect(rowsAt()[0].balance).toBe(9000);
    expect(rowsAt()[0].savingsGrowth).toBeUndefined();
  });

  it('grows what is left, above inflation, at the chosen rate', () => {
    const [first] = rowsAt(5);
    expect(first.balance).toBeCloseTo((9000 * 1.05) / 1.02);
    expect(first.savingsGrowth).toBeCloseTo((9000 * 1.05) / 1.02 - 9000);
  });

  it('grows a part year by only the share still to come', () => {
    const today = new Date(2026, 6, 2);
    const [first] = buildCashflow(saver(), 1000, 2026, undefined, 10000, {
      today,
      savingsGrowthPct: 5,
    });
    // 2 July to 31 December is 183 of 2026's 365 days.
    const left = first.balance! - first.savingsGrowth!;
    expect(first.balance).toBeCloseTo(left * (1.05 / 1.02) ** (183 / 365));
  });

  it('does not grow a balance below zero', () => {
    const rows = rowsAt(5, 500);
    expect(rows[0].balance).toBe(-500);
    expect(rows[0].savingsGrowth).toBeUndefined();
  });

  it('adds a growth column to the download only when there is growth', () => {
    expect(buildCashflowCsv(rowsAt(), saver())).not.toContain('savings_growth');
    expect(buildCashflowCsv(rowsAt(5), saver())).toContain('savings_growth');
  });

  it.each([
    [undefined, 'held flat in today', 'keeps its value'],
    [5, 'grow at 5% a year before inflation', 'grows at 5% a year'],
  ])('states the %s rate by the verdict and in the notes', (rate, by, note) => {
    const { getByTestId, container } = renderWithI18n(
      <CombinedPensionCashflow
        people={saver()}
        targetAnnual={1000}
        isas={{ total: 10000 }}
        savingsGrowthPct={rate}
        formatMoney={(value) => `£${value.toFixed(2)}`}
      />
    );
    expect(getByTestId('verdict-savings-growth')).toHaveTextContent(by);
    expect(container).toHaveTextContent(note);
  });
});

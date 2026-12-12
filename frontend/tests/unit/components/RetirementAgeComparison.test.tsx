import '@/setupTests';
import { render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { createInstance } from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import en from '@/locales/en/translation.json';
import RetirementAgeComparison from '@/components/RetirementAgeComparison';
import { DEFAULT_DRAWDOWN, type Drawdown } from '@/utils/drawdown';
import type { Budget } from '@/utils/expenses';
import {
  agesIn,
  buildCashflow,
  savingsOutlook,
  type CashflowPerson,
  type CashflowRow,
} from '@/utils/pensionCashflow';

// Aged 60 and retired, with no pot: only the savings pay the bills. The salary
// counts only for a what-if that has this person still working.
const saver = {
  owner: 'alex',
  name: 'Alex',
  salaryGross: 20000,
  contributionAnnual: 0,
  pensionMethod: 'net_pay',
  forecast: {
    dob: '1966-06-15',
    retirement_age: 60,
    current_age: 60,
    state_pension_age: 67,
    projected_pot_gbp: 0,
    pension_pot_gbp: 0,
    earliest_retirement_age: null,
    investment_growth_pct: 5,
    inflation_pct: 2,
    retirement_income_breakdown: { defined_contribution_annual: 0 },
    forecast: [60, 61, 62].map((age) => ({ age, income: 0 })),
  },
} as unknown as CashflowPerson;

/** The same person with money expected in the second year of the plan. */
const heir: CashflowPerson = {
  ...saver,
  lumpSums: [{ label: 'Gift', year: 2027, amount: 5000 }],
};

const withForecast = (
  person: CashflowPerson,
  forecast: Partial<CashflowPerson['forecast']>
): CashflowPerson => ({
  ...person,
  forecast: { ...person.forecast, ...forecast },
});

const money = (value: number) => `£${value.toFixed(2)}`;
const BUDGET: Budget = { current_expenses_monthly: 1000 };
const SAVINGS = 31500;

type Inputs = {
  target?: number;
  budget?: Budget;
  savings?: number;
  drawdown?: Drawdown;
};

/** The cashflow run directly, to compare a line of the comparison with. */
const cashflow = (
  people: CashflowPerson[],
  {
    target = 12000,
    budget = BUDGET,
    savings = SAVINGS,
    drawdown = DEFAULT_DRAWDOWN,
  }: Inputs = {}
) =>
  buildCashflow(people, target, 2026, budget, savings, {
    today: new Date(),
    drawdown,
  });

/** The cells a row should hold for a cashflow, spelled out independently. */
function verdictOf(rows: CashflowRow[], people: CashflowPerson[]) {
  const outlook = savingsOutlook(rows)!;
  const { runOutYear, lowest, end, usedUpYear, thin } = outlook;
  if (runOutYear !== null) {
    return `No: the savings run out in ${runOutYear} (${agesIn(people, runOutYear)}); the lowest balance is ${money(lowest.balance)} | —`;
  }
  const left = money(end.savings + end.pots + end.locked);
  if (thin) return `Yes, with little or no margin | ${left}`;
  return usedUpYear === null
    ? `Yes | ${left}`
    : `Yes; savings used up in ${usedUpYear}, pensions pay the rest | ${left}`;
}

type Props = ComponentProps<typeof RetirementAgeComparison>;

function renderComparison(overrides: Partial<Props> = {}) {
  const i18n = createInstance();
  i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  const element = (changes: Partial<Props>) => (
    <I18nextProvider i18n={i18n}>
      <RetirementAgeComparison
        people={[saver]}
        targetAnnual={12000}
        budget={BUDGET}
        isas={{ total: SAVINGS }}
        currentAge={60}
        deathAge={63}
        forecastAt={() => Promise.reject(new Error('not forecast'))}
        personFrom={() => saver}
        formatMoney={money}
        {...changes}
      />
    </I18nextProvider>
  );
  const view = render(element(overrides));
  return {
    rerender: (changes: Partial<Props>) =>
      view.rerender(element({ ...overrides, ...changes })),
  };
}

/** A row's cells after its label: lasts, left, difference; or its note. */
async function cells(label: string) {
  const heading = await screen.findByRole('rowheader', { name: label });
  return Array.from(
    heading.closest('tr')!.querySelectorAll('td'),
    (cell) => cell.textContent ?? ''
  );
}

/** A row's "does the money last" and "left at the end" cells, or its note. */
async function line(label: string) {
  return (await cells(label)).slice(0, 2).join(' | ');
}

const PLAN = 'Retiring at 60 (your plan)';
const LOWER = 'All spending 10% lower, every year';
const HIGHER = 'All spending 10% higher, every year';
const NO_LUMPS = 'Without the expected lump sums';
const LOWEST_GROWTH = 'Lower pension investment growth';
const POT_FALL =
  'Pension pots fall 30% in the first retired year, then grow as planned (an illustration, not a forecast)';

// A whole first year, so the totals are exact.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('RetirementAgeComparison verdict line (#11947)', () => {
  const planLine = async (savings: number, people = [saver]) => {
    renderComparison({ people, isas: { total: savings } });
    const age = people[0].forecast.retirement_age;
    return line(`Retiring at ${age} (your plan)`);
  };

  it('says little or no margin when the lowest balance is a sliver', async () => {
    const text = await planLine(36500);
    expect(text).toContain('with little or no margin');
  });

  it('says the money lasts when there is a comfortable margin', async () => {
    const text = await planLine(90000);
    expect(text).toMatch(/^Yes/);
    expect(text).not.toContain('little or no margin');
  });

  // Regression guard, not a red test: the component already returns `unknown`
  // when `savingsOutlook` is null (it sets `runOutYear` to undefined).
  it('claims no outcome when the balance is unknown (#11901)', async () => {
    // Still working with no salary entered, so no year has a known balance.
    const worker = {
      ...withForecast(saver, { retirement_age: 62 }),
      salaryGross: undefined,
    };
    const text = await planLine(90000, [worker]);
    expect(text).toContain('Not known');
    expect(text).not.toContain('Yes');
    expect(text).not.toContain('£0');
  });
});

describe('RetirementAgeComparison with a partner (#11959)', () => {
  const partner = { ...saver, owner: 'sam', name: 'Sam' };

  it('names whose age changes and says the other age is unchanged', async () => {
    renderComparison({ people: [saver, partner] });
    expect(
      await screen.findByText('Alex retiring at 60 (your plan)')
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'The retirement age lines change only Alex’s age; the retirement age for Sam is unchanged. The other lines apply to the whole plan.'
      )
    ).toBeInTheDocument();
  });

  it('keeps the single-person wording without a partner', async () => {
    renderComparison();
    await screen.findByText(PLAN);
    expect(screen.queryByText(/is unchanged/)).not.toBeInTheDocument();
  });
});

describe('RetirementAgeComparison what-ifs (#12076)', () => {
  it('shows the plan first, then one line for each single change', async () => {
    renderComparison();
    await screen.findByText(PLAN);
    const labels = screen
      .getAllByRole('rowheader')
      .map((item) => item.textContent);
    expect(labels).toEqual([
      PLAN,
      // 58 has already passed, so only the later age is offered.
      'Retiring at 62',
      LOWER,
      HIGHER,
      NO_LUMPS,
      LOWEST_GROWTH,
      POT_FALL,
    ]);
  });

  it('forecasts another retirement age and changes nothing else', async () => {
    const forecastAt = vi
      .fn()
      .mockResolvedValue({ ...saver.forecast, retirement_age: 62 });
    renderComparison({
      forecastAt,
      personFrom: (forecast) => ({ ...saver, forecast }),
    });
    const later = [withForecast(saver, { retirement_age: 62 })];
    const text = await line('Retiring at 62');
    expect(text).toBe(verdictOf(cashflow(later), later));
    expect(text).not.toBe(await line(PLAN));
    expect(forecastAt.mock.calls).toEqual([[62]]);
  });

  it.each([
    [LOWER, 0.9],
    [HIGHER, 1.1],
  ])('matches the cashflow for "%s"', async (label, factor) => {
    renderComparison({ people: [heir] });
    const changed = cashflow([heir], {
      target: 12000 * factor,
      budget: { current_expenses_monthly: 1000 * factor },
    });
    expect(await line(PLAN)).toBe(verdictOf(cashflow([heir]), [heir]));
    const text = await line(label);
    expect(text).toBe(verdictOf(changed, [heir]));
    expect(text).not.toBe(await line(PLAN));
  });

  it('scales every budget line when spending is itemised', async () => {
    const items = (monthly: number): Budget => ({
      expense_items: [
        { label: 'Bills', amount: monthly, frequency: 'monthly' },
        {
          label: 'Loan',
          amount: monthly / 2,
          frequency: 'monthly',
          end_year: 2026,
        },
      ],
    });
    renderComparison({ people: [heir], budget: items(800) });
    const changed = cashflow([heir], { budget: items(880) });
    expect(await line(HIGHER)).toBe(verdictOf(changed, [heir]));
  });

  it('matches the cashflow with the expected lump sums left out', async () => {
    renderComparison({ people: [heir] });
    const bare = [{ ...heir, lumpSums: undefined }];
    const text = await line(NO_LUMPS);
    expect(text).toBe(verdictOf(cashflow(bare), bare));
    expect(text).not.toBe(await line(PLAN));
  });

  it('says there is nothing to leave out when no lump sum is due', async () => {
    // Entered, but long after the plan ends.
    const late = { ...saver, lumpSums: [{ ...heir.lumpSums![0], year: 2090 }] };
    renderComparison({ people: [late] });
    expect(await line(NO_LUMPS)).toBe(
      'No expected lump sums fall within the plan, so there is nothing to leave out.'
    );
  });

  it('matches the cashflow with the forecast at lower growth', async () => {
    // Savings fall 4500 short; only the larger pot can make that up.
    const owner = withForecast(saver, { projected_pot_gbp: 40000 });
    const slower = [
      withForecast(owner, {
        investment_growth_pct: 3,
        projected_pot_gbp: 2000,
      }),
    ];
    const load = vi.fn().mockResolvedValue(slower);
    renderComparison({
      people: [owner],
      lowerGrowth: { from: 5, to: 3, load },
    });
    const text = await line(
      'Pension investment growth 3% a year instead of 5%'
    );
    expect(text).toBe(verdictOf(cashflow(slower), slower));
    expect(text).not.toBe(await line(PLAN));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('offers no lower step when the plan already uses the lowest', async () => {
    renderComparison();
    expect(await line(LOWEST_GROWTH)).toBe(
      'Your plan already uses the lowest growth choice, so there is no lower step.'
    );
  });

  it('keeps the other lines when one change cannot be forecast', async () => {
    renderComparison({
      lowerGrowth: {
        from: 5,
        to: 3,
        load: () => Promise.reject(new Error('down')),
      },
    });
    expect(
      await line('Pension investment growth 3% a year instead of 5%')
    ).toBe('Could not be forecast | —');
    expect(await line(PLAN)).toBe(verdictOf(cashflow([saver]), [saver]));
  });

  it('claims no outcome on a what-if line when the balance is unknown', async () => {
    // Still working with no salary entered, so no year has a known balance.
    const worker = {
      ...withForecast(saver, { retirement_age: 62 }),
      salaryGross: undefined,
    };
    renderComparison({ people: [worker] });
    expect(await line(LOWER)).toBe(
      'Not known | —'
    );
  });

  it('keeps the other lines when another age cannot be forecast', async () => {
    // The default `forecastAt` here always rejects.
    renderComparison();
    expect(await line('Retiring at 62')).toBe(
      'Could not be forecast | —'
    );
    expect(await line(PLAN)).toBe(verdictOf(cashflow([saver]), [saver]));
    expect(await line(LOWER)).toMatch(/^(Yes|No)/);
  });

  it('follows a changed drawdown choice without comparing again', async () => {
    const owner = withForecast(saver, { projected_pot_gbp: 40000 });
    const view = renderComparison({ people: [owner] });
    const before = await line(PLAN);
    const drawdown: Drawdown = {
      ...DEFAULT_DRAWDOWN,
      order: 'allowance_first',
    };
    view.rerender({ drawdown });
    expect(await line(PLAN)).toBe(
      verdictOf(cashflow([owner], { drawdown }), [owner])
    );
    expect(await line(PLAN)).not.toBe(before);
  });
});

describe('what-if difference from the plan (#12189)', () => {
  const signed = (value: number) =>
    `${value > 0 ? '+' : '−'}${money(Math.abs(value))}`;
  const leftOf = (rows: CashflowRow[]) => {
    const { end } = savingsOutlook(rows)!;
    return end.savings + end.pots + end.locked;
  };

  it('shows each change against what the plan leaves', async () => {
    renderComparison({ isas: { total: 90000 } });
    const own = cashflow([saver], { savings: 90000 });
    const higher = cashflow([saver], {
      target: 13200,
      budget: { current_expenses_monthly: 1100 },
      savings: 90000,
    });
    expect((await cells(PLAN))[2]).toBe('—');
    expect((await cells(HIGHER))[2]).toBe(signed(leftOf(higher) - leftOf(own)));
  });

  it('says Same for a change that leaves what the plan leaves', async () => {
    renderComparison({
      isas: { total: 90000 },
      lowerGrowth: { from: 5, to: 3, load: () => Promise.resolve([saver]) },
    });
    const growth = 'Pension investment growth 3% a year instead of 5%';
    expect((await cells(growth))[2]).toBe('Same');
  });

  it('waits to be scrolled into view before forecasting', async () => {
    const forecastAt = vi.fn().mockRejectedValue(new Error('not forecast'));
    const observer = window.IntersectionObserver;
    window.IntersectionObserver = class {
      observe() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
    try {
      renderComparison({ forecastAt });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(forecastAt).not.toHaveBeenCalled();
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
    } finally {
      window.IntersectionObserver = observer;
    }
  });
});

describe('what-ifs with a savings growth rate (#12057)', () => {
  const grown = (rate: number) =>
    verdictOf(
      buildCashflow([saver], 12000, 2026, BUDGET, SAVINGS, {
        today: new Date(),
        drawdown: DEFAULT_DRAWDOWN,
        savingsGrowthPct: rate,
      }),
      [saver]
    );

  it('grows savings at the chosen rate, and follows a change of rate', async () => {
    const { rerender } = renderComparison({ savingsGrowthPct: 20 });
    expect(await line(PLAN)).toBe(grown(20));
    rerender({ savingsGrowthPct: 3 });
    expect(await line(PLAN)).toBe(grown(3));
    expect(grown(20)).not.toBe(grown(3));
  });
});

describe('RetirementAgeComparison risk what-ifs (#12121)', () => {
  /** The person with a plan running to the year before `until`. */
  const plannedTo = (person: CashflowPerson, until: number) =>
    withForecast(person, {
      forecast: Array.from({ length: until - 60 }, (_, i) => ({
        age: 60 + i,
        income: 0,
      })),
    });

  it('matches the cashflow with the forecast planned to a later age', async () => {
    const load = vi.fn(async (age: number) => [plannedTo(saver, age)]);
    renderComparison({ longerPlan: { until: 63, load } });
    for (const age of [95, 100]) {
      const longer = [plannedTo(saver, age)];
      const text = await line(`The plan runs to ${age}`);
      expect(text).toBe(verdictOf(cashflow(longer), longer));
      expect(text).not.toBe(await line(PLAN));
    }
    expect(load.mock.calls).toEqual([[95], [100]]);
  });

  it('offers only the ages past the one already planned to', async () => {
    const load = vi.fn(async (age: number) => [plannedTo(saver, age)]);
    renderComparison({ longerPlan: { until: 95, load } });
    await line('The plan runs to 100');
    expect(screen.queryByText('The plan runs to 95')).not.toBeInTheDocument();
    expect(load.mock.calls).toEqual([[100]]);
  });

  it('keeps the other lines when a longer plan cannot be forecast', async () => {
    renderComparison({
      longerPlan: {
        until: 95,
        load: () => Promise.reject(new Error('down')),
      },
    });
    expect(await line('The plan runs to 100')).toBe(
      'Could not be forecast | —'
    );
    expect(await line(PLAN)).toBe(verdictOf(cashflow([saver]), [saver]));
  });

  it('matches the cashflow with the pot 30% lower at retirement', async () => {
    // Already retired, so a fall in the first retired year is a smaller pot now.
    const owner = withForecast(saver, { projected_pot_gbp: 6000 });
    renderComparison({ people: [owner] });
    const fallen = [withForecast(saver, { projected_pot_gbp: 4200 })];
    const text = await line(POT_FALL);
    expect(text).toBe(verdictOf(cashflow(fallen), fallen));
    expect(text).not.toBe(await line(PLAN));
  });
});

import { useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { PensionForecastResponse } from '../api';
import {
  lumpSumCount,
  withoutLumpSums,
  type CashflowPerson,
} from '../utils/pensionCashflow';
import {
  SPENDING_CHANGE,
  whatIfCashflow,
  whatIfOutcome,
  type WhatIfOutcome,
  type WhatIfPlan,
} from '../utils/pensionWhatIf';

const OFFSETS = [-2, 2];

/** The next investment growth choice down from the plan's. */
export type LowerGrowth = {
  from: number;
  to: number;
  /** Everyone's forecast at the lower rate. Read only. */
  load: () => Promise<CashflowPerson[]>;
};

type Props = WhatIfPlan & {
  /** The first person's current age and the age the plan runs to. */
  currentAge: number;
  deathAge: number;
  /** A forecast for the first person at another retirement age. Read only. */
  forecastAt: (age: number) => Promise<PensionForecastResponse>;
  /** Wraps a forecast as the first person's cashflow input. */
  personFrom: (forecast: PensionForecastResponse) => CashflowPerson;
  /** Absent when the plan already uses the lowest growth choice. */
  lowerGrowth?: LowerGrowth;
  formatMoney: (value: number) => string;
};

/** People with one input changed, or 'failed' when they could not be forecast. */
type Changed = CashflowPerson[] | 'failed';

/** The what-ifs that need a new forecast; the rest are worked out from the plan. */
type Fetched = {
  ages: Array<{ age: number; people: Changed }>;
  growth: Changed | null;
};

type Line = { id: string; label: string; text: string };

type Describe = (people: Changed, spendingFactor?: number) => string;

const attempt = async (
  load: () => Promise<CashflowPerson[]>
): Promise<Changed> => {
  try {
    return await load();
  } catch {
    // Shown on that row as a change that could not be forecast.
    return 'failed';
  }
};

function outcomeText(
  t: TFunction,
  outcome: WhatIfOutcome,
  formatMoney: Props['formatMoney']
): string {
  const { runOutYear, lowest, left, usedUpYear, thin, ages } = outcome;
  if (runOutYear === undefined) return t('pensionForecast.compare.unknown');
  if (runOutYear !== null) {
    return t('pensionForecast.compare.runOut', {
      year: runOutYear,
      ages,
      lowest: formatMoney(lowest ?? 0),
    });
  }
  let key = usedUpYear === null ? 'lasts' : 'usedUp';
  if (thin) key = 'thin';
  return t(`pensionForecast.compare.${key}`, {
    year: usedUpYear,
    lowest: formatMoney(lowest ?? 0),
    left: formatMoney(left ?? 0),
  });
}

/** The plan's own verdict, then one line for each other retirement age. */
function ageLines(
  t: TFunction,
  plan: WhatIfPlan,
  ages: Fetched['ages'],
  describe: Describe
): Line[] {
  const [owner] = plan.people;
  // Only the first person's age moves, so with a partner every line says whose.
  const named = plan.people.length > 1 ? 'Named' : '';
  const label = (key: string, age: number) =>
    t(`pensionForecast.compare.${key}${named}`, { name: owner.name, age });
  return [
    {
      id: 'plan',
      label: label('atChosen', owner.forecast.retirement_age),
      text: describe(plan.people),
    },
    ...ages.map(({ age, people }) => ({
      id: `age-${age}`,
      label: label('atAge', age),
      text: describe(people),
    })),
  ];
}

function spendingLines(
  t: TFunction,
  people: CashflowPerson[],
  describe: Describe
): Line[] {
  const percent = Math.round(SPENDING_CHANGE * 100);
  return [
    { key: 'spendingLower', factor: 1 - SPENDING_CHANGE },
    { key: 'spendingHigher', factor: 1 + SPENDING_CHANGE },
  ].map(({ key, factor }) => ({
    id: key,
    label: t(`pensionForecast.compare.${key}`, { percent }),
    text: describe(people, factor),
  }));
}

function lumpSumLine(
  t: TFunction,
  plan: WhatIfPlan,
  today: Date,
  describe: Describe
): Line {
  const entered = lumpSumCount(plan.people, whatIfCashflow(plan, today)) > 0;
  return {
    id: 'noLumpSums',
    label: t('pensionForecast.compare.noLumpSums'),
    text: entered
      ? describe(withoutLumpSums(plan.people))
      : t('pensionForecast.compare.noLumpSumsEntered'),
  };
}

function growthLine(
  t: TFunction,
  lowerGrowth: LowerGrowth | undefined,
  people: Changed | null,
  describe: Describe
): Line {
  if (!lowerGrowth || people === null) {
    return {
      id: 'growth',
      label: t('pensionForecast.compare.growthLowestLabel'),
      text: t('pensionForecast.compare.growthLowest'),
    };
  }
  const { from, to } = lowerGrowth;
  return {
    id: 'growth',
    label: t('pensionForecast.compare.growth', { from, to }),
    text: describe(people),
  };
}

/**
 * "What if one thing changed?" beside the savings verdict: another retirement
 * age, spending a little lower or higher, no expected lump sums, or lower
 * investment growth (#11871, #12076). Each line changes that one input and runs
 * the same cashflow. It never writes the settings, so the saved plan is
 * untouched. The pot still cannot be drawn before the access age: the forecast
 * and the cashflow both apply that rule.
 */
export default function RetirementAgeComparison(props: Props) {
  const { people, targetAnnual, budget, isas, drawdown } = props;
  const { currentAge, deathAge, forecastAt, personFrom } = props;
  const { lowerGrowth, formatMoney, savingsGrowthPct } = props;
  const { t } = useTranslation();
  const [fetched, setFetched] = useState<Fetched | null>(null);
  const [busy, setBusy] = useState(false);
  const [owner, ...others] = people;
  const otherAges = OFFSETS.map(
    (offset) => owner.forecast.retirement_age + offset
  ).filter((age) => age >= currentAge && age < deathAge);

  const run = async () => {
    setBusy(true);
    const [ages, growth] = await Promise.all([
      Promise.all(
        otherAges.map(async (age) => ({
          age,
          people: await attempt(async () => [
            personFrom(await forecastAt(age)),
            ...others,
          ]),
        }))
      ),
      lowerGrowth ? attempt(lowerGrowth.load) : null,
    ]);
    setFetched({ ages, growth });
    setBusy(false);
  };

  // Worked out as it is shown, so a changed drawdown or savings rate carries
  // through.
  const lines = (done: Fetched): Line[] => {
    const plan = {
      people,
      targetAnnual,
      budget,
      isas,
      drawdown,
      savingsGrowthPct,
    };
    const today = new Date();
    const describe: Describe = (changed, spendingFactor) => {
      if (changed === 'failed') return t('pensionForecast.compare.failed');
      const rows = whatIfCashflow(
        { ...plan, people: changed },
        today,
        spendingFactor
      );
      return outcomeText(t, whatIfOutcome(changed, rows), formatMoney);
    };
    return [
      ...ageLines(t, plan, done.ages, describe),
      ...spendingLines(t, people, describe),
      lumpSumLine(t, plan, today, describe),
      growthLine(t, lowerGrowth, done.growth, describe),
    ];
  };

  return (
    <section
      aria-label={t('pensionForecast.compare.heading')}
      className="space-y-2 rounded-2xl bg-[var(--surface-card-bg)] p-4 text-sm shadow-sm"
    >
      <h3 className="text-lg font-semibold text-[var(--surface-card-color)]">
        {t('pensionForecast.compare.heading')}
      </h3>
      <p className="text-xs text-[var(--surface-muted-color)]">
        {t('pensionForecast.compare.helper')}
      </p>
      {others.length > 0 && (
        <p className="text-xs text-[var(--surface-muted-color)]">
          {t('pensionForecast.compare.onlyOne', {
            name: owner.name,
            others: others.map((person) => person.name).join(', '),
          })}
        </p>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={run}
        className="rounded-full border border-blue-600 px-4 py-2 text-sm font-semibold text-blue-700 disabled:opacity-60"
      >
        {t('pensionForecast.compare.button')}
      </button>
      {fetched && (
        <ul className="space-y-1 text-[var(--surface-card-color)]">
          {lines(fetched).map((line) => (
            <li key={line.id}>
              <span className="font-medium">{line.label}</span> {line.text}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

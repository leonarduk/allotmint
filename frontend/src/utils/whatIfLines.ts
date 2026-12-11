import type { TFunction } from 'i18next';
import type { PensionForecastResponse } from '../api';
import {
  lumpSumCount,
  withoutLumpSums,
  type CashflowPerson,
} from './pensionCashflow';
import {
  LONGER_PLAN_AGES,
  POT_FALL,
  SPENDING_CHANGE,
  whatIfCashflow,
  whatIfOutcome,
  type WhatIfOutcome,
  type WhatIfPlan,
} from './pensionWhatIf';

/**
 * The "what if one thing changed?" lines (#11871, #12076, #12121): which forecasts they
 * need and how each is worded. Pension Forecast and the plan summary (#12100)
 * both build them here, so the two cannot disagree.
 */

const OFFSETS = [-2, 2];

/** The next investment growth choice down from the plan's. */
export type LowerGrowth = {
  from: number;
  to: number;
  /** Everyone's forecast at the lower rate. Read only. */
  load: () => Promise<CashflowPerson[]>;
};

/** Plans that run longer than the one entered. */
export type LongerPlan = {
  /** The earliest plan-until age among the people planned for. */
  until: number;
  /** Everyone's forecast planned to at least `age`. Read only. */
  load: (age: number) => Promise<CashflowPerson[]>;
};

/** People with one input changed, or 'failed' when they could not be forecast. */
type Changed = CashflowPerson[] | 'failed';

/** The what-ifs that need a new forecast; the rest are worked out from the plan. */
export type FetchedWhatIfs = {
  ages: Array<{ age: number; people: Changed }>;
  growth: Changed | null;
  longer: Array<{ age: number; people: Changed }>;
};

export type WhatIfSource = {
  people: CashflowPerson[];
  /** The first person's current age and the age the plan runs to. */
  currentAge: number;
  deathAge: number;
  /** A forecast for the first person at another retirement age. Read only. */
  forecastAt: (age: number) => Promise<PensionForecastResponse>;
  /** Wraps a forecast as the first person's cashflow input. */
  personFrom: (forecast: PensionForecastResponse) => CashflowPerson;
  /** Absent when the plan already uses the lowest growth choice. */
  lowerGrowth?: LowerGrowth;
  longerPlan?: LongerPlan;
};

export type WhatIfLine = { id: string; label: string; text: string };

type Describe = (
  people: Changed,
  spendingFactor?: number,
  retirementPotFactor?: number
) => string;

type FormatMoney = (value: number) => string;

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

/** Run the forecasts the what-ifs need. Never throws; a failure marks its line. */
export async function fetchWhatIfs(
  source: WhatIfSource
): Promise<FetchedWhatIfs> {
  const { people, currentAge, deathAge, forecastAt, personFrom } = source;
  const { longerPlan } = source;
  const [owner, ...others] = people;
  const otherAges = OFFSETS.map(
    (offset) => owner.forecast.retirement_age + offset
  ).filter((age) => age >= currentAge && age < deathAge);
  const longerAges = longerPlan
    ? LONGER_PLAN_AGES.filter((age) => age > longerPlan.until)
    : [];
  const [ages, growth, longer] = await Promise.all([
    Promise.all(
      otherAges.map(async (age) => ({
        age,
        people: await attempt(async () => [
          personFrom(await forecastAt(age)),
          ...others,
        ]),
      }))
    ),
    source.lowerGrowth ? attempt(source.lowerGrowth.load) : null,
    Promise.all(
      longerAges.map(async (age) => ({
        age,
        people: await attempt(() => longerPlan!.load(age)),
      }))
    ),
  ]);
  return { ages, growth, longer };
}

function outcomeText(
  t: TFunction,
  outcome: WhatIfOutcome,
  formatMoney: FormatMoney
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
  ages: FetchedWhatIfs['ages'],
  describe: Describe
): WhatIfLine[] {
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
): WhatIfLine[] {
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
): WhatIfLine {
  const entered = lumpSumCount(plan.people, whatIfCashflow(plan, today)) > 0;
  return {
    id: 'noLumpSums',
    label: t('pensionForecast.compare.noLumpSums'),
    text: entered
      ? describe(withoutLumpSums(plan.people))
      : t('pensionForecast.compare.noLumpSumsEntered'),
  };
}

function longerPlanLines(
  t: TFunction,
  people: CashflowPerson[],
  longer: FetchedWhatIfs['longer'],
  describe: Describe
): WhatIfLine[] {
  const key = people.length > 1 ? 'longerPlanBoth' : 'longerPlan';
  return longer.map(({ age, people: changed }) => ({
    id: `plan-to-${age}`,
    label: t(`pensionForecast.compare.${key}`, { age }),
    text: describe(changed),
  }));
}

function potFallLine(
  t: TFunction,
  people: CashflowPerson[],
  describe: Describe
): WhatIfLine {
  return {
    id: 'potFall',
    label: t('pensionForecast.compare.potFall', {
      percent: Math.round(POT_FALL * 100),
    }),
    text: describe(people, undefined, 1 - POT_FALL),
  };
}

function growthLine(
  t: TFunction,
  lowerGrowth: LowerGrowth | undefined,
  people: Changed | null,
  describe: Describe
): WhatIfLine {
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

/** Every what-if line for the plan, in the order they are shown. */
export function whatIfLines(
  t: TFunction,
  plan: WhatIfPlan,
  fetched: FetchedWhatIfs,
  lowerGrowth: LowerGrowth | undefined,
  formatMoney: FormatMoney
): WhatIfLine[] {
  const today = new Date();
  const describe: Describe = (changed, spendingFactor, retirementPotFactor) => {
    if (changed === 'failed') return t('pensionForecast.compare.failed');
    const rows = whatIfCashflow(
      { ...plan, people: changed },
      today,
      spendingFactor,
      retirementPotFactor
    );
    return outcomeText(t, whatIfOutcome(changed, rows), formatMoney);
  };
  return [
    ...ageLines(t, plan, fetched.ages, describe),
    ...spendingLines(t, plan.people, describe),
    lumpSumLine(t, plan, today, describe),
    growthLine(t, lowerGrowth, fetched.growth, describe),
    ...longerPlanLines(t, plan.people, fetched.longer, describe),
    potFallLine(t, plan.people, describe),
  ];
}

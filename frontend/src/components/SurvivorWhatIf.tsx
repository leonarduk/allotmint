import { useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { whatIfOutcomeText } from '../lib/whatIfOutcomeText';
import { whatIfOutcome, type WhatIfPlan } from '../utils/pensionWhatIf';
import {
  planEndRange,
  survivorWhatIf,
  type PlanEndRange,
  type SurvivorWhatIf as Result,
} from '../utils/survivorWhatIf';

const INPUT_CLASS =
  'w-full rounded-md border border-[var(--surface-card-border)] px-3 py-2 text-sm shadow-sm focus:border-[var(--surface-muted-color)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]';
const LABEL_CLASS = 'block text-xs text-[var(--surface-muted-color)]';

/** An age the what-if starts at: 75 where the plan allows it. */
const DEFAULT_AGE = 75;

type Props = WhatIfPlan & { formatMoney: (value: number) => string };

const startingAge = (range: PlanEndRange | null) =>
  range ? Math.min(Math.max(DEFAULT_AGE, range.min), range.max) : DEFAULT_AGE;

/** The survivor's first year alone, in words. */
function firstYearText(
  t: TFunction,
  result: Result,
  ended: string,
  formatMoney: Props['formatMoney']
): string[] {
  const { first } = result;
  if (!first)
    return [t('pensionForecast.survivor.noSurvivor', { name: ended })];
  const values = {
    year: first.year,
    survivor: first.survivor.name,
    age: first.age,
    income: formatMoney(first.income),
    spending: formatMoney(first.spending ?? 0),
    gap: formatMoney(Math.abs(first.gap ?? 0)),
  };
  const key =
    first.gap === null
      ? 'firstYearUnknown'
      : first.gap >= 0
        ? 'firstYearSurplus'
        : 'firstYearShortfall';
  const lines = [t(`pensionForecast.survivor.${key}`, values)];
  if (first.survivorPension >= 0.5) {
    lines.push(
      t('pensionForecast.survivor.pensionPaid', {
        amount: formatMoney(first.survivorPension),
        name: ended,
      })
    );
  } else if (result.hasPensions) {
    lines.push(t('pensionForecast.survivor.pensionNone', { name: ended }));
  }
  return lines;
}

/**
 * "If one of you dies first" (#12097): the same cashflow as the verdict with
 * one person's plan ending at an age chosen here, to show the survivor's
 * income against the household's spending. Read only: nothing is saved.
 */
export default function SurvivorWhatIf(props: Props) {
  const { formatMoney, ...plan } = props;
  const { people, targetAnnual, budget, isas, drawdown, savingsGrowthPct } =
    plan;
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const range = planEndRange(people[index]);
  const [age, setAge] = useState(String(startingAge(range)));
  const chosen = Number(age);
  const valid =
    range !== null &&
    Number.isInteger(chosen) &&
    chosen >= range.min &&
    chosen <= range.max;
  const ended = people[index].name;
  // A whole cashflow, so worked out again only when an input changes.
  const result = useMemo(
    () =>
      valid
        ? survivorWhatIf(
            { people, targetAnnual, budget, isas, drawdown, savingsGrowthPct },
            index,
            chosen,
            new Date()
          )
        : null,
    [
      valid,
      people,
      targetAnnual,
      budget,
      isas,
      drawdown,
      savingsGrowthPct,
      index,
      chosen,
    ]
  );

  const choose = (next: number) => {
    setIndex(next);
    setAge(String(startingAge(planEndRange(people[next]))));
  };

  return (
    <section
      aria-labelledby="survivor-whatif-heading"
      data-testid="survivor-whatif"
      className="space-y-2 rounded-2xl bg-[var(--surface-card-bg)] p-4 text-sm shadow-sm"
    >
      <h3
        id="survivor-whatif-heading"
        className="text-lg font-semibold text-[var(--surface-card-color)]"
      >
        {t('pensionForecast.survivor.heading')}
      </h3>
      <p className="text-xs text-[var(--surface-muted-color)]">
        {t('pensionForecast.survivor.helper')}
      </p>
      <div className="grid gap-2 sm:grid-cols-2 sm:items-end">
        <div className="space-y-1">
          <label className={LABEL_CLASS} htmlFor="survivor-whatif-who">
            {t('pensionForecast.survivor.who')}
          </label>
          <select
            id="survivor-whatif-who"
            className={INPUT_CLASS}
            value={index}
            onChange={(event) => choose(Number(event.target.value))}
          >
            {people.map((person, i) => (
              <option key={person.owner} value={i}>
                {person.name}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label className={LABEL_CLASS} htmlFor="survivor-whatif-age">
            {t('pensionForecast.survivor.age', { name: ended })}
          </label>
          <input
            id="survivor-whatif-age"
            type="number"
            min={range?.min}
            max={range?.max}
            className={INPUT_CLASS}
            value={age}
            onChange={(event) => setAge(event.target.value)}
          />
        </div>
      </div>
      {!valid && (
        <p role="alert" className="text-xs text-red-600">
          {range
            ? t('pensionForecast.survivor.range', { ...range, name: ended })
            : t('pensionForecast.survivor.noRange', { name: ended })}
        </p>
      )}
      {result && (
        <div
          role="status"
          className="space-y-1 text-[var(--surface-card-color)]"
        >
          {firstYearText(t, result, ended, formatMoney).map((line) => (
            <p key={line}>{line}</p>
          ))}
          <p>
            <span className="font-medium">
              {t('pensionForecast.survivor.savings', {
                name: ended,
                age: chosen,
              })}
            </span>{' '}
            {whatIfOutcomeText(
              t,
              whatIfOutcome(result.people, result.rows),
              formatMoney
            )}
          </p>
        </div>
      )}
    </section>
  );
}

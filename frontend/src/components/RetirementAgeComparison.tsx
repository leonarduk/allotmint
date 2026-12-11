import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PensionForecastResponse } from '../api';
import { DEFAULT_DRAWDOWN, type Drawdown } from '../utils/drawdown';
import type { Budget } from '../utils/expenses';
import type { IsaSavings } from '../utils/isaSavings';
import {
  agesIn,
  buildCashflow,
  savingsOutlook,
  type CashflowPerson,
} from '../utils/pensionCashflow';

const OFFSETS = [-2, 0, 2];

type Outcome = {
  age: number;
  /** Null when the balance is unknown, so nothing is claimed about it. */
  runOutYear: number | null | undefined;
  lowest: number | null;
  thin?: boolean;
  ages: string;
  error?: boolean;
};

type Props = {
  people: CashflowPerson[];
  targetAnnual: number;
  budget?: Budget;
  isas: IsaSavings;
  drawdown?: Drawdown;
  savingsGrowthPct?: number;
  /** The first person's current age and the age the plan runs to. */
  currentAge: number;
  deathAge: number;
  /** A forecast for the first person at another retirement age. Read only. */
  forecastAt: (age: number) => Promise<PensionForecastResponse>;
  /** Wraps a forecast as the first person's cashflow input. */
  personFrom: (forecast: PensionForecastResponse) => CashflowPerson;
  formatMoney: (value: number) => string;
};

const rowLabelKey = (isChosen: boolean, shared: boolean) => {
  const key = isChosen ? 'atChosen' : 'atAge';
  return `pensionForecast.compare.${key}${shared ? 'Named' : ''}`;
};

/**
 * What retiring a couple of years earlier or later would do to the savings,
 * worked out in this component only. It asks for forecasts at other ages and
 * never writes the settings, so the saved plan is untouched (#11871). The pot
 * still cannot be drawn before the access age: the forecast and the cashflow
 * both apply that rule.
 */
export default function RetirementAgeComparison({
  people,
  targetAnnual,
  budget,
  isas,
  drawdown = DEFAULT_DRAWDOWN,
  savingsGrowthPct,
  currentAge,
  deathAge,
  forecastAt,
  personFrom,
  formatMoney,
}: Props) {
  const { t } = useTranslation();
  const chosen = people[0].forecast.retirement_age;
  const ages = OFFSETS.map((offset) => chosen + offset).filter(
    (age) => age >= currentAge && age < deathAge
  );
  const [outcomes, setOutcomes] = useState<Outcome[] | null>(null);
  const [busy, setBusy] = useState(false);
  // Only the first person's age moves, so with a partner every row says whose.
  const [owner, ...others] = people;
  const shared = others.length > 0;

  const run = async () => {
    setBusy(true);
    const today = new Date();
    const results = await Promise.all(
      ages.map(async (age): Promise<Outcome> => {
        try {
          const forecast =
            age === chosen ? people[0].forecast : await forecastAt(age);
          const first = age === chosen ? people[0] : personFrom(forecast);
          const rows = buildCashflow(
            [first, ...people.slice(1)],
            targetAnnual,
            today.getFullYear(),
            budget,
            'total' in isas ? isas.total : 0,
            { today, drawdown, savingsGrowthPct }
          );
          const outlook = savingsOutlook(rows);
          return {
            age,
            runOutYear: outlook ? outlook.runOutYear : undefined,
            lowest: outlook ? outlook.lowest.balance : null,
            thin: outlook?.thin ?? false,
            ages: outlook?.runOutYear
              ? agesIn([first, ...people.slice(1)], outlook.runOutYear)
              : '',
          };
        } catch {
          return {
            age,
            runOutYear: undefined,
            lowest: null,
            ages: '',
            error: true,
          };
        }
      })
    );
    setOutcomes(results);
    setBusy(false);
  };

  const describe = (outcome: Outcome) => {
    if (outcome.error) return t('pensionForecast.compare.failed');
    if (outcome.runOutYear === undefined)
      return t('pensionForecast.compare.unknown');
    if (outcome.runOutYear !== null)
      return t('pensionForecast.compare.runOut', {
        year: outcome.runOutYear,
        ages: outcome.ages,
      });
    return t(
      outcome.thin
        ? 'pensionForecast.compare.thin'
        : 'pensionForecast.compare.lasts',
      {
        lowest: formatMoney(Math.max(0, outcome.lowest ?? 0)),
      }
    );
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
      {shared && (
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
      {outcomes && (
        <ul className="space-y-1 text-[var(--surface-card-color)]">
          {outcomes.map((outcome) => (
            <li key={outcome.age}>
              <span className="font-medium">
                {t(rowLabelKey(outcome.age === chosen, shared), {
                  name: owner.name,
                  age: outcome.age,
                })}
              </span>{' '}
              {describe(outcome)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

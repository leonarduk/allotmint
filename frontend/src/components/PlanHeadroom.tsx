import { useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { PensionForecastResponse } from '../api';
import type { CashflowPerson } from '../utils/pensionCashflow';
import {
  earliestLastingAge,
  planLasts,
  spendingHeadroom,
  whatIfCashflow,
  type EarliestAge,
  type SpendingHeadroom,
  type WhatIfPlan,
} from '../utils/pensionWhatIf';

type Props = WhatIfPlan & {
  /** The first person's current age and the age the plan runs to. */
  currentAge: number;
  deathAge: number;
  /** A forecast for the first person at another retirement age. Read only. */
  forecastAt: (age: number) => Promise<PensionForecastResponse>;
  /** Wraps a forecast as the first person's cashflow input. */
  personFrom: (forecast: PensionForecastResponse) => CashflowPerson;
  formatMoney: (value: number) => string;
};

type Solved = {
  /** The inputs these figures were worked out from. */
  key: string;
  spending: SpendingHeadroom;
  /** Absent while other ages are still being forecast. */
  age?: EarliestAge | { kind: 'failed' };
};

/**
 * Both figures, worked out after the verdict has been painted. Forecasts for
 * other ages are kept, so a changed drawdown or savings rate asks for none.
 */
function useHeadroom(props: Props): Solved | null {
  const { people, targetAnnual, budget, isas, drawdown } = props;
  const { savingsGrowthPct, currentAge, deathAge } = props;
  const plan: WhatIfPlan = {
    people,
    targetAnnual,
    budget,
    isas,
    drawdown,
    savingsGrowthPct,
  };
  const key = JSON.stringify([plan, currentAge, deathAge]);
  const latest = useRef({ plan, props });
  latest.current = { plan, props };
  const forecasts = useRef(new Map<number, Promise<CashflowPerson>>());
  const [solved, setSolved] = useState<Solved | null>(null);

  useEffect(() => {
    let current = true;
    const solve = async () => {
      const { plan, props } = latest.current;
      const today = new Date();
      const spending = spendingHeadroom(plan, today);
      if (!spending) return;
      setSolved({ key, spending });
      const [owner, ...others] = plan.people;
      const lastsAt = async (age: number) => {
        // The search is dropped once newer inputs replace these.
        if (!current) return null;
        let person = owner;
        if (age !== owner.forecast.retirement_age) {
          const cached =
            forecasts.current.get(age) ??
            props.forecastAt(age).then(props.personFrom);
          forecasts.current.set(age, cached);
          person = await cached;
        }
        const changed = [person, ...others];
        return planLasts(
          changed,
          whatIfCashflow({ ...plan, people: changed }, today)
        );
      };
      let age: Solved['age'];
      try {
        age = await earliestLastingAge(
          owner.forecast.retirement_age,
          props.currentAge,
          props.deathAge - 1,
          lastsAt
        );
      } catch {
        // Shown as an age that could not be forecast.
        forecasts.current.clear();
        age = { kind: 'failed' };
      }
      if (current) setSolved({ key, spending, age });
    };
    const timer = setTimeout(solve, 0);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key]);

  return solved?.key === key ? solved : null;
}

function spendingText(
  t: TFunction,
  { kind, monthlyChange, monthly }: SpendingHeadroom,
  formatMoney: Props['formatMoney']
): string {
  const values = {
    amount: formatMoney(Math.abs(monthlyChange)),
    percent: Math.round((Math.abs(monthlyChange) / monthly) * 100),
    step: formatMoney(1),
  };
  if (kind === 'never') return t('pensionForecast.headroom.spendingNever');
  if (kind === 'beyond') {
    return t('pensionForecast.headroom.spendingBeyond', values);
  }
  if (monthlyChange === 0) {
    return t('pensionForecast.headroom.spendingNone', values);
  }
  return t(
    monthlyChange > 0
      ? 'pensionForecast.headroom.spendingMore'
      : 'pensionForecast.headroom.spendingLess',
    values
  );
}

function ageText(t: TFunction, result: NonNullable<Solved['age']>): string {
  const age = 'age' in result ? result.age : 0;
  const keys = {
    earliest: 'ageEarliest',
    youngest: 'ageYoungest',
    none: 'ageNone',
    unknown: 'ageUnknown',
    failed: 'ageFailed',
  };
  return t(`pensionForecast.headroom.${keys[result.kind]}`, {
    age,
    below: age - 1,
  });
}

/**
 * How much room the plan has, beside the savings verdict: the spending and the
 * retirement age at which it stops lasting (#12120). Arithmetic on the plan's
 * own cashflow; it never writes the settings. Nothing is shown when the savings
 * balance is unknown, as there is then no verdict either.
 */
export default function PlanHeadroom(props: Props) {
  const { people, formatMoney } = props;
  const { t } = useTranslation();
  const solved = useHeadroom(props);
  if (!solved) return null;
  const { spending, age } = solved;
  const [owner, ...others] = people;
  const muted = 'text-xs text-[var(--surface-muted-color)]';
  return (
    <section
      aria-label={t('pensionForecast.headroom.heading')}
      className="space-y-1 rounded-2xl bg-[var(--surface-card-bg)] p-4 text-sm text-[var(--surface-card-color)] shadow-sm"
    >
      <h3 className="font-semibold">{t('pensionForecast.headroom.heading')}</h3>
      <p data-testid="headroom-spending">
        {spendingText(t, spending, formatMoney)}
      </p>
      <p data-testid="headroom-age">
        {age ? ageText(t, age) : t('pensionForecast.headroom.working')}
      </p>
      <p className={muted}>
        {t(
          spending.year === null
            ? 'pensionForecast.headroom.basisTarget'
            : 'pensionForecast.headroom.basisYear',
          { year: spending.year, monthly: formatMoney(spending.monthly) }
        )}
      </p>
      <p className={muted}>{t('pensionForecast.headroom.heldFixed')}</p>
      {others.length > 0 && (
        <p className={muted}>
          {t('pensionForecast.headroom.onlyOne', {
            name: owner.name,
            others: others.map((person) => person.name).join(', '),
          })}
        </p>
      )}
    </section>
  );
}

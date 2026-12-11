import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { savingsVerdictText } from '../lib/savingsVerdictText';
import {
  whatIfCashflow,
  withPartTimeWork,
  type WhatIfPlan,
} from '../utils/pensionWhatIf';

const INPUT_CLASS =
  'w-full rounded-md border border-[var(--surface-card-border)] px-3 py-2 text-sm shadow-sm focus:border-[var(--surface-muted-color)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]';
const FIELD_LABEL = 'block text-xs text-[var(--surface-muted-color)]';
const MAX_YEARS = 40;

type Props = WhatIfPlan & { formatMoney: (value: number) => string };

/**
 * "What if you worked part-time for a while after retiring?" (#12127). It adds
 * one earnings line to a copy of the plan and shows that verdict beside the
 * plan's own. Nothing is saved.
 */
export default function PartTimeWhatIf({ formatMoney, ...plan }: Props) {
  const { t } = useTranslation();
  const [amount, setAmount] = useState('');
  const [years, setYears] = useState('3');
  const [who, setWho] = useState(0);
  const person = plan.people[who] ?? plan.people[0];
  const earned = Number(amount);
  const count = Number(years);
  const ready =
    earned > 0 && Number.isInteger(count) && count >= 1 && count <= MAX_YEARS;

  const verdict = (people: WhatIfPlan['people']) => {
    const rows = whatIfCashflow({ ...plan, people }, new Date());
    return (
      savingsVerdictText(t, rows, people, formatMoney) ??
      t('pensionForecast.compare.unknown')
    );
  };

  return (
    <section
      aria-label={t('pensionForecast.partTime.heading')}
      className="space-y-2 rounded-2xl bg-[var(--surface-card-bg)] p-4 text-sm shadow-sm"
    >
      <h3 className="text-lg font-semibold text-[var(--surface-card-color)]">
        {t('pensionForecast.partTime.heading')}
      </h3>
      <p className="text-xs text-[var(--surface-muted-color)]">
        {t('pensionForecast.partTime.helper')}
      </p>
      <div className="grid gap-2 sm:grid-cols-3">
        {plan.people.length > 1 && (
          <div className="space-y-1">
            <label className={FIELD_LABEL} htmlFor="part-time-who">
              {t('pensionForecast.partTime.who')}
            </label>
            <select
              id="part-time-who"
              className={INPUT_CLASS}
              value={who}
              onChange={(event) => setWho(Number(event.target.value))}
            >
              {plan.people.map((p, i) => (
                <option key={p.owner} value={i}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="space-y-1">
          <label className={FIELD_LABEL} htmlFor="part-time-amount">
            {t('pensionForecast.partTime.amount')}
          </label>
          <input
            id="part-time-amount"
            type="number"
            min={0}
            className={INPUT_CLASS}
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            // Enter must not run the surrounding forecast form.
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.preventDefault();
            }}
          />
        </div>
        <div className="space-y-1">
          <label className={FIELD_LABEL} htmlFor="part-time-years">
            {t('pensionForecast.partTime.years')}
          </label>
          <input
            id="part-time-years"
            type="number"
            min={1}
            max={MAX_YEARS}
            className={INPUT_CLASS}
            value={years}
            onChange={(event) => setYears(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.preventDefault();
            }}
          />
        </div>
      </div>
      {ready && (
        <div role="status" className="text-[var(--surface-card-color)]">
          <p>
            {t('pensionForecast.partTime.asPlanned')} {verdict(plan.people)}
          </p>
          <p className="font-medium">
            {t('pensionForecast.partTime.withWork', {
              name: person.name,
              amount: formatMoney(earned),
              count,
            })}{' '}
            {verdict(
              withPartTimeWork(
                plan.people,
                who,
                {
                  label: t('pensionForecast.partTime.lineLabel'),
                  amount: earned,
                  years: count,
                },
                new Date()
              )
            )}
          </p>
        </div>
      )}
    </section>
  );
}

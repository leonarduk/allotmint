import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WhatIfPlan } from '../utils/pensionWhatIf';
import {
  fetchWhatIfs,
  whatIfLines,
  type FetchedWhatIfs,
  type WhatIfSource,
} from '../utils/whatIfLines';

type Props = WhatIfPlan &
  Omit<WhatIfSource, 'people'> & {
    formatMoney: (value: number) => string;
  };

/**
 * "What if one thing changed?" beside the savings verdict: another retirement
 * age, spending a little lower or higher, no expected lump sums, lower
 * investment growth, a longer plan, or a fall in the pots at retirement
 * (#11871, #12076, #12121). Each line changes that one input and runs
 * the same cashflow. It never writes the settings, so the saved plan is
 * untouched. The pot still cannot be drawn before the access age: the forecast
 * and the cashflow both apply that rule.
 */
export default function RetirementAgeComparison(props: Props) {
  const { people, targetAnnual, budget, isas, drawdown } = props;
  const { lowerGrowth, formatMoney, savingsGrowthPct } = props;
  const { t } = useTranslation();
  const [fetched, setFetched] = useState<FetchedWhatIfs | null>(null);
  const [busy, setBusy] = useState(false);
  const [owner, ...others] = people;

  const run = async () => {
    setBusy(true);
    setFetched(await fetchWhatIfs(props));
    setBusy(false);
  };

  // Worked out as it is shown, so a changed drawdown or savings rate carries
  // through.
  const lines = (done: FetchedWhatIfs) =>
    whatIfLines(
      t,
      { people, targetAnnual, budget, isas, drawdown, savingsGrowthPct },
      done,
      lowerGrowth,
      formatMoney
    );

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

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { WhatIfPlan } from '../utils/pensionWhatIf';
import {
  fetchWhatIfs,
  whatIfLines,
  type FetchedWhatIfs,
  type WhatIfSource,
} from '../utils/whatIfLines';
import WhatIfTable from './WhatIfTable';

type Props = WhatIfPlan &
  Omit<WhatIfSource, 'people'> & {
    formatMoney: (value: number) => string;
    /** The other what-ifs, shown as closed rows under the same heading. */
    children?: ReactNode;
  };

/**
 * Run the what-ifs once the section is scrolled into view, so the verdict is
 * not held up by the extra forecasts (#12122). Run once per mount.
 */
function useLazyWhatIfs(source: WhatIfSource) {
  const ref = useRef<HTMLElement>(null);
  const latest = useRef(source);
  latest.current = source;
  const [fetched, setFetched] = useState<FetchedWhatIfs | null>(null);

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      const done = await fetchWhatIfs(latest.current);
      if (current) setFetched(done);
    };
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      timer = setTimeout(run, 0);
    });
    if (ref.current) observer.observe(ref.current);
    return () => {
      current = false;
      clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  return { ref, fetched };
}

/**
 * "What if one thing changed?" beside the savings verdict: another retirement
 * age, spending a little lower or higher, no expected lump sums, lower
 * investment growth, a longer plan, or a fall in the pots at retirement
 * (#11871, #12076, #12121). Each row changes that one input and runs
 * the same cashflow. It never writes the settings, so the saved plan is
 * untouched. The pot still cannot be drawn before the access age: the forecast
 * and the cashflow both apply that rule.
 */
export default function RetirementAgeComparison(props: Props) {
  const { people, targetAnnual, budget, isas, drawdown } = props;
  const { lowerGrowth, formatMoney, savingsGrowthPct } = props;
  const { t } = useTranslation();
  const { ref, fetched } = useLazyWhatIfs(props);
  const [owner, ...others] = people;

  return (
    <section
      ref={ref}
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
      {fetched ? (
        // Worked out as it is shown, so a changed drawdown or savings rate
        // carries through.
        <div className="text-[var(--surface-card-color)]">
          <WhatIfTable
            lines={whatIfLines(
              t,
              { people, targetAnnual, budget, isas, drawdown, savingsGrowthPct },
              fetched,
              lowerGrowth,
              formatMoney
            )}
          />
        </div>
      ) : (
        <p role="status">{t('planSummary.whatIfsLoading')}</p>
      )}
      {props.children}
    </section>
  );
}

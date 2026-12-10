import { useTranslation } from 'react-i18next';
import type { RetirementReadinessInputs } from '../api';

// The card's headline figure with its scope and out-of-date state kept beside
// it, so it cannot be read as a result for the whole household plan (#11958).

export default function RetirementReadinessHeadline({
  inputs,
  income,
  survivalPct,
  windowCount,
  horizonYears,
  outOfDate,
}: {
  inputs: RetirementReadinessInputs;
  income: string;
  survivalPct: number;
  windowCount: number;
  horizonYears: number;
  outOfDate: boolean;
}) {
  const { t, i18n } = useTranslation();
  const included = [t('retirementReadiness.part.pot', 'your pension pot')];
  if (inputs.state_pension_annual) {
    included.push(t('retirementReadiness.part.statePension', 'State Pension'));
  }
  if (inputs.db_pensions?.length) {
    included.push(
      t('retirementReadiness.part.definedBenefit', 'defined benefit pensions')
    );
  }

  return (
    <div className="space-y-1" data-testid="retirement-readiness-headline">
      <p
        className="text-sm font-semibold text-[var(--surface-card-color)]"
        data-testid="retirement-readiness-sentence"
      >
        {outOfDate && (
          <span
            className="mr-1 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900"
            data-testid="retirement-readiness-headline-stale"
          >
            {t(
              'retirementReadiness.headlineStale',
              "Out of date: not run on the page's current inputs"
            )}
          </span>
        )}{' '}
        {t(
          'retirementReadiness.sentence',
          "Before tax, in today's money, {{income}} a year from age {{from}} to {{to}} would have lasted in {{pct}}% of the {{count}} historical {{years}}-year windows.",
          {
            income,
            from: inputs.retirement_age,
            to: inputs.death_age,
            pct: survivalPct,
            count: windowCount,
            years: horizonYears,
          }
        )}
      </p>
      <p
        className="text-sm text-[var(--surface-card-color)]"
        data-testid="retirement-readiness-headline-scope"
      >
        {t(
          'retirementReadiness.headlineScope',
          'This figure counts only: {{included}}. It is before tax.',
          { included: new Intl.ListFormat(i18n.language).format(included) }
        )}
      </p>
    </div>
  );
}

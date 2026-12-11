import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { getAllowances } from '../api';

/** A shortfall under this share of planned-to-date is not worth a note: the
 *  latest payment may simply not have been recorded yet. */
export const MATERIAL_SHORTFALL_SHARE = 0.1;

type Check =
  | { kind: 'short'; planned: number; recorded: number }
  | { kind: 'unknown' }
  | null;

type Allowances = Awaited<ReturnType<typeof getAllowances>>;

function checkPlan(plan: Allowances['planned_pension']): Check {
  // Nothing saved to compare with.
  if (!plan) return null;
  if (plan.unreadable || plan.recorded_gbp == null) return { kind: 'unknown' };
  const { planned_to_date_gbp: planned, recorded_gbp: recorded } = plan;
  return planned - recorded > planned * MATERIAL_SHORTFALL_SHARE
    ? { kind: 'short', planned, recorded }
    : null;
}

type Props = {
  owner: string;
  name: string;
  /** Changes once newly saved inputs reach the server, to compare again. */
  refreshKey: number;
  formatMoney: (value: number) => string;
};

/**
 * Says when the pension contributions recorded this tax year fall well short of
 * the plan, using the same figures as Tax & Cash (#12049). Information only:
 * the projection is not changed.
 */
export default function PensionContributionGapNote({
  owner,
  name,
  refreshKey,
  formatMoney,
}: Props) {
  const { t } = useTranslation();
  const [result, setResult] = useState<{ owner: string; check: Check }>();

  useEffect(() => {
    let cancelled = false;
    getAllowances(owner)
      .then((data) => {
        if (!cancelled) {
          setResult({ owner, check: checkPlan(data.planned_pension) });
        }
      })
      .catch((ex: unknown) => {
        console.warn('Recorded pension contributions unavailable', ex);
        if (!cancelled) setResult({ owner, check: { kind: 'unknown' } });
      });
    return () => {
      cancelled = true;
    };
  }, [owner, refreshKey]);

  const check = result?.owner === owner ? result.check : null;
  if (!check) return null;

  return (
    <p
      role="note"
      data-testid="contribution-gap-note"
      className="rounded-2xl border border-blue-300 bg-blue-50 px-4 py-3 text-sm text-blue-900"
    >
      {check.kind === 'short'
        ? t('pensionForecast.contributionGap.short', {
            name,
            planned: formatMoney(check.planned),
            recorded: formatMoney(check.recorded),
          })
        : t('pensionForecast.contributionGap.unknown', { name })}{' '}
      <Link
        to={`/tax-tools?${new URLSearchParams({ owner })}`}
        className="font-semibold underline"
      >
        {t('pensionForecast.contributionGap.link')}
      </Link>
    </p>
  );
}

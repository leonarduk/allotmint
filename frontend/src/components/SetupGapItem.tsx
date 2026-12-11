import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { formatPlanMoney } from '../lib/savingsVerdictText';
import { DEFAULT_MONTHLY_SPENDING } from '../utils/pensionDefaults';
import { setupStepPath, type SetupGap } from '../utils/setupGaps';
import { FULL_NEW_STATE_PENSION_ANNUAL_GBP } from '../utils/ukPensionFigures';

function gapText(t: ReturnType<typeof useTranslation>['t'], gap: SetupGap) {
  switch (gap.kind) {
    case 'noBudget':
      return t('planStatus.gaps.noBudget', {
        amount: formatPlanMoney(DEFAULT_MONTHLY_SPENDING),
      });
    case 'noStatePension':
      return t('planStatus.gaps.noStatePension', {
        name: gap.name,
        amount: formatPlanMoney(FULL_NEW_STATE_PENSION_ANNUAL_GBP),
      });
    default:
      return t(`planStatus.gaps.${gap.kind}`, { name: gap.name });
  }
}

/**
 * One missing setup input in the plan status's gap list, with a link to where
 * it is recorded: Accounts for accounts, the guided setup for the rest.
 */
export function SetupGapItem({ gap }: { gap: SetupGap }) {
  const { t } = useTranslation();
  const link =
    gap.kind === 'noAccounts'
      ? {
          to: `/accounts?${new URLSearchParams({ owner: gap.owner })}`,
          label: t('planStatus.links.accounts'),
        }
      : { to: setupStepPath(gap), label: t('planStatus.links.setup') };
  return (
    <>
      {gapText(t, gap)}{' '}
      <Link to={link.to} className="font-semibold underline">
        {link.label}
      </Link>
    </>
  );
}

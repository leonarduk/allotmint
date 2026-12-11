import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { OwnerSummary } from '../../types';
import { SetupStepFrame, type StepNav } from './SetupStepFrame';
import { ownerDisplayName as ownerLabel } from '../../utils/owners';

/**
 * Step 2: the accounts recorded and how holdings get in. Accounts are added
 * on the Accounts page, so this step only shows them and links there.
 */
export function AccountsStep({
  owners,
  you,
  nav,
}: {
  owners: OwnerSummary[];
  you: string;
  nav: StepNav;
}) {
  const { t } = useTranslation();
  const summary = owners.find((o) => o.owner === you);
  const accounts = summary?.accounts ?? [];
  const name = ownerLabel(owners, you);
  const recorded =
    accounts.length === 0 ? (
      <p>{t('planSetup.accounts.none', { name })}</p>
    ) : (
      <>
        <p>{t('planSetup.accounts.count', { name, count: accounts.length })}</p>
        <ul className="list-disc pl-5">
          {accounts.map((account) => (
            <li key={account}>
              {summary?.account_labels?.[account] ?? account}
            </li>
          ))}
        </ul>
      </>
    );
  return (
    <SetupStepFrame
      step="accounts"
      nav={nav}
      recorded={recorded}
      readOnly={false}
    >
      <p className="text-sm">
        {t('planSetup.accounts.how')}{' '}
        <Link
          to={`/accounts?${new URLSearchParams({ owner: you })}`}
          className="font-semibold underline"
        >
          {t('planSetup.links.accounts')}
        </Link>
      </p>
    </SetupStepFrame>
  );
}

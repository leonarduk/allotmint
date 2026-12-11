import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { OwnerSummary } from '../../types';
import {
  ownerDisplayName as ownerLabel,
  rememberOwner,
} from '../../utils/owners';
import { SetupStepFrame, type StepNav } from './SetupStepFrame';

/**
 * Step 1: who is using the app. The choice is kept in this browser, so owner
 * pages open on them (#12048); nothing is saved on the server.
 */
export function YouStep({
  owners,
  you,
  onChoose,
  nav,
}: {
  owners: OwnerSummary[];
  you: string;
  onChoose: (owner: string) => void;
  nav: StepNav;
}) {
  const { t } = useTranslation();
  const adults = owners.filter((o) => !o.is_child);
  const [chosen, setChosen] = useState(you);
  const recorded =
    owners.length === 0 ? (
      <p>{t('planSetup.you.noUsers')}</p>
    ) : (
      <>
        <p>
          {t('planSetup.you.users', {
            names: owners.map((o) => ownerLabel(owners, o.owner)).join(', '),
          })}
        </p>
        <p>{t('planSetup.you.current', { name: ownerLabel(owners, you) })}</p>
      </>
    );
  // Leaving the step as done carries on with the person chosen.
  const chooseNav: StepNav = {
    ...nav,
    onDone: (outcome) =>
      outcome === 'done' && chosen ? onChoose(chosen) : nav.onDone(outcome),
  };
  return (
    <SetupStepFrame
      step="you"
      nav={chooseNav}
      recorded={recorded}
      readOnly={false}
      invalid={chosen ? null : t('planSetup.you.choose')}
      onConfirm={
        adults.length ? async () => rememberOwner(owners, chosen) : undefined
      }
    >
      {adults.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">
            {t('planSetup.you.question')}
          </legend>
          {adults.map((o) => (
            <label key={o.owner} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="setup-you"
                value={o.owner}
                checked={chosen === o.owner}
                onChange={() => setChosen(o.owner)}
              />
              {ownerLabel(owners, o.owner)}
            </label>
          ))}
        </fieldset>
      )}
      <p className="text-sm">
        {t('planSetup.you.addUsers')}{' '}
        <Link to="/accounts" className="font-semibold underline">
          {t('planSetup.links.accounts')}
        </Link>
      </p>
    </SetupStepFrame>
  );
}

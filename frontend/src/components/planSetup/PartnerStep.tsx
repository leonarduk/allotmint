import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  saveSettingsPatch,
  type SetupRecord,
} from '../../hooks/useSetupRecord';
import type { OwnerSummary } from '../../types';
import { SetupStepFrame, type StepNav } from './SetupStepFrame';
import { ownerDisplayName as ownerLabel } from '../../utils/owners';

/**
 * Step 6: plan alone or together with another adult in the household. Saving
 * links both people, as choosing a partner on Pension Forecast does.
 */
export function PartnerStep({
  record,
  owners,
  readOnly,
  nav,
}: {
  record: SetupRecord;
  owners: OwnerSummary[];
  readOnly: boolean;
  nav: StepNav;
}) {
  const { t } = useTranslation();
  const others = owners.filter((o) => !o.is_child && o.owner !== record.owner);
  const [chosen, setChosen] = useState(record.partner);
  const options = [
    { value: '', label: t('planSetup.partner.alone') },
    ...others.map((o) => ({
      value: o.owner,
      label: ownerLabel(owners, o.owner),
    })),
  ];
  const recorded = (
    <p>
      {record.partner
        ? t('planSetup.partner.together', {
            name: ownerLabel(owners, record.partner),
          })
        : t('planSetup.partner.planningAlone')}
    </p>
  );
  const confirm = async () => {
    if (chosen === record.partner) return;
    await saveSettingsPatch(record.owner, { partner: chosen || undefined });
  };
  return (
    <SetupStepFrame
      step="partner"
      nav={nav}
      recorded={recorded}
      readOnly={readOnly}
      onConfirm={others.length ? confirm : undefined}
    >
      {others.length === 0 ? (
        <p className="text-sm">{t('planSetup.partner.noOthers')}</p>
      ) : (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">
            {t('planSetup.partner.question')}
          </legend>
          {options.map((option) => (
            <label
              key={option.value || 'alone'}
              className="flex items-center gap-2 text-sm"
            >
              <input
                type="radio"
                name="setup-partner"
                value={option.value}
                checked={chosen === option.value}
                onChange={() => setChosen(option.value)}
              />
              {option.label}
            </label>
          ))}
          <p className="text-xs text-[var(--surface-muted-color)]">
            {t('planSetup.partner.theirInputs')}
          </p>
        </fieldset>
      )}
    </SetupStepFrame>
  );
}

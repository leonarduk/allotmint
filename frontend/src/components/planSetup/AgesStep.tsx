import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { putPensionProfile } from '../../api';
import {
  saveSettingsPatch,
  type SetupRecord,
} from '../../hooks/useSetupRecord';
import { DEFAULT_DEATH_AGE } from '../../utils/pensionDefaults';
import { localDateISO } from '../../lib/date';
import { formatIsoDate } from './dates';
import { agesProblem, EARLIEST_DOB } from './validation';
import {
  SETUP_INPUT_CLASS,
  SETUP_LABEL_CLASS,
  SetupStepFrame,
  type StepNav,
} from './SetupStepFrame';

function Recorded({ record }: { record: SetupRecord }) {
  const { t, i18n } = useTranslation();
  const { profile, settings } = record;
  return (
    <>
      <p>
        {profile
          ? t('planSetup.ages.dob', {
              date: formatIsoDate(profile.dob, i18n.language),
            })
          : t('planSetup.ages.noDob')}
      </p>
      {profile && (
        <p>
          {t('planSetup.ages.statePensionAge', {
            age: profile.state_pension_age,
          })}
        </p>
      )}
      <p>
        {settings.retirement_age !== undefined
          ? t('planSetup.ages.retirementAge', { age: settings.retirement_age })
          : t('planSetup.ages.noRetirementAge')}
      </p>
    </>
  );
}

/** Step 3: date of birth and planned retirement age. */
export function AgesStep({
  record,
  readOnly,
  nav,
}: {
  record: SetupRecord;
  readOnly: boolean;
  nav: StepNav;
}) {
  const { t } = useTranslation();
  const [dob, setDob] = useState(record.profile?.dob ?? '');
  const [ageText, setAgeText] = useState(
    record.settings.retirement_age?.toString() ?? ''
  );
  const deathAge = record.settings.death_age ?? DEFAULT_DEATH_AGE;
  const confirm = async () => {
    if (dob && dob !== record.profile?.dob) {
      await putPensionProfile(record.owner, dob);
    }
    const age = ageText === '' ? undefined : Number(ageText);
    if (age !== record.settings.retirement_age) {
      await saveSettingsPatch(record.owner, { retirement_age: age });
    }
  };
  return (
    <SetupStepFrame
      step="ages"
      nav={nav}
      recorded={<Recorded record={record} />}
      readOnly={readOnly}
      invalid={agesProblem(t, dob, ageText, deathAge)}
      onConfirm={confirm}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <label className={SETUP_LABEL_CLASS} htmlFor="setup-dob">
            {t('planSetup.ages.dobLabel')}
          </label>
          <input
            id="setup-dob"
            type="date"
            min={EARLIEST_DOB}
            max={localDateISO()}
            className={SETUP_INPUT_CLASS}
            value={dob}
            onChange={(e) => setDob(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <label className={SETUP_LABEL_CLASS} htmlFor="setup-retirement-age">
            {t('planSetup.ages.retirementAgeLabel')}
          </label>
          <input
            id="setup-retirement-age"
            type="number"
            inputMode="numeric"
            className={SETUP_INPUT_CLASS}
            value={ageText}
            onChange={(e) => setAgeText(e.target.value.trim())}
            aria-describedby="setup-retirement-age-help"
          />
          <p
            id="setup-retirement-age-help"
            className="text-xs text-[var(--surface-muted-color)]"
          >
            {t('planSetup.ages.retirementAgeHelp')}
          </p>
        </div>
      </div>
    </SetupStepFrame>
  );
}

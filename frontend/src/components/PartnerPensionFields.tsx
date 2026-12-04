import { useTranslation } from 'react-i18next';
import type { PensionForecastSettings, PensionProfileResponse } from '../api';
import { usePensionNumberFields } from '../hooks/usePensionNumberFields';
import { retirementDate } from '../utils/pensionCashflow';
import { DEFAULT_DEATH_AGE } from '../utils/pensionDefaults';
import { FULL_NEW_STATE_PENSION_ANNUAL_GBP } from '../utils/ukPensionFigures';
import PersonCashFields from './PersonCashFields';
import ContributionControl, { TaperWarning } from './ContributionControl';

const INPUT_CLASS =
  'w-full rounded-md border border-[var(--surface-card-border)] px-3 py-2 text-sm shadow-sm focus:border-[var(--surface-muted-color)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]';

type Props = {
  owner: string;
  name: string;
  settings: PensionForecastSettings;
  update: (patch: PensionForecastSettings) => void;
  profile: PensionProfileResponse | null;
  loading: boolean;
  formatMoney: (value: number) => string;
};

function NumberInput({
  id,
  label,
  value,
  onChange,
  helper,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  helper?: string;
}) {
  return (
    <div className="space-y-2">
      <label
        className="block text-sm font-medium text-[var(--surface-muted-color)]"
        htmlFor={id}
      >
        {label}
      </label>
      <input
        id={id}
        type="number"
        className={INPUT_CLASS}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {helper && (
        <p className="text-xs text-[var(--surface-muted-color)]">{helper}</p>
      )}
    </div>
  );
}

/** The partner's own inputs, saved to their settings rather than the viewer's. */
export default function PartnerPensionFields({
  owner,
  name,
  settings,
  update,
  profile,
  loading,
  formatMoney,
}: Props) {
  const { t, i18n } = useTranslation();
  const fields = usePensionNumberFields(owner, settings, update);
  const retirementText = fields.text(
    'retirement_age',
    profile?.state_pension_age
  );
  const retiresOn =
    profile && Number(retirementText) > 0
      ? retirementDate(profile.dob, Number(retirementText)).toLocaleDateString(
          i18n.language,
          { month: 'long', year: 'numeric' }
        )
      : null;
  return (
    <fieldset className="space-y-4 rounded-2xl border border-[var(--surface-card-border)] p-4">
      <legend className="px-1 text-sm font-semibold text-[var(--surface-card-color)]">
        {t('pensionForecast.combine.detailsHeading', { name })}
      </legend>
      <div className="grid gap-4 sm:grid-cols-2">
        <NumberInput
          id="partner-retirement-age"
          label={t('pensionForecast.combine.retirementAge', { name })}
          value={retirementText}
          onChange={(value) => fields.onInput('retirement_age', value)}
          helper={
            retiresOn
              ? t('pensionForecast.combine.retiresOn', { date: retiresOn })
              : undefined
          }
        />
        <NumberInput
          id="partner-death-age"
          label={t('pensionForecast.combine.deathAge', { name })}
          value={fields.text('death_age', DEFAULT_DEATH_AGE)}
          onChange={(value) => fields.onInput('death_age', value)}
        />
      </div>
      <NumberInput
        id="partner-state-pension"
        label={t('pensionForecast.combine.statePension', { name })}
        value={fields.text(
          'state_pension_annual',
          FULL_NEW_STATE_PENSION_ANNUAL_GBP
        )}
        onChange={(value) => fields.onInput('state_pension_annual', value)}
      />
      <ContributionControl
        side="own"
        owner={owner}
        name={name}
        id="partner-monthly-savings"
        label={t('pensionForecast.combine.monthlySavings', { name })}
        loading={loading}
        settings={settings}
        update={update}
        formatMoney={formatMoney}
      />
      <ContributionControl
        side="employer"
        owner={owner}
        name={name}
        id="partner-employer-contribution"
        label={t('pensionForecast.combine.employerContribution', { name })}
        loading={loading}
        settings={settings}
        update={update}
        formatMoney={formatMoney}
      />
      <TaperWarning name={name} settings={settings} formatMoney={formatMoney} />
      <PersonCashFields
        owner={owner}
        name={name}
        settings={settings}
        update={update}
        profile={profile}
        loading={loading}
        formatMoney={formatMoney}
      />
    </fieldset>
  );
}

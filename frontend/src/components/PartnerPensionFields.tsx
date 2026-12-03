import { useTranslation } from 'react-i18next';
import type { PensionForecastSettings, PensionProfileResponse } from '../api';
import { usePensionNumberFields } from '../hooks/usePensionNumberFields';
import { retirementDate } from '../utils/pensionCashflow';
import {
  DEFAULT_DEATH_AGE,
  DEFAULT_EMPLOYER_CONTRIBUTION,
  DEFAULT_MONTHLY_SAVINGS,
} from '../utils/pensionDefaults';
import {
  FULL_NEW_STATE_PENSION_ANNUAL_GBP,
  PENSION_MONTHLY_ALLOWANCE_GBP,
} from '../utils/ukPensionFigures';
import PersonCashFields from './PersonCashFields';
import { SliderControl } from './SliderControl';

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
  const savings = settings.monthly_savings ?? DEFAULT_MONTHLY_SAVINGS;
  const employer =
    settings.employer_contribution_monthly ?? DEFAULT_EMPLOYER_CONTRIBUTION;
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
  // Both contributions share the partner's own annual allowance.
  const capped = (value: number, other: number) =>
    Math.max(0, Math.min(value, PENSION_MONTHLY_ALLOWANCE_GBP - other));
  const sliderProps = {
    min: 0,
    max: PENSION_MONTHLY_ALLOWANCE_GBP,
    step: 50,
    formatValue: formatMoney,
    getValueText: formatMoney,
  };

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
      <SliderControl
        {...sliderProps}
        id="partner-monthly-savings"
        label={t('pensionForecast.combine.monthlySavings', { name })}
        value={savings}
        onChange={(value) =>
          update({ monthly_savings: capped(value, employer) })
        }
      />
      <SliderControl
        {...sliderProps}
        id="partner-employer-contribution"
        label={t('pensionForecast.combine.employerContribution', { name })}
        value={employer}
        onChange={(value) =>
          update({ employer_contribution_monthly: capped(value, savings) })
        }
      />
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

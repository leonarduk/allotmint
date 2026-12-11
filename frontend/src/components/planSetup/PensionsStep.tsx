import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { PensionForecastSettings } from '../../api';
import {
  saveSettingsPatch,
  type SetupRecord,
} from '../../hooks/useSetupRecord';
import { formatPlanMoney } from '../../lib/savingsVerdictText';
import { monthlyContributions } from '../../utils/pensionContributions';
import { FULL_NEW_STATE_PENSION_ANNUAL_GBP } from '../../utils/ukPensionFigures';
import DbPensions from '../DbPensions';
import { localDateISO } from '../../lib/date';
import { formatIsoDate } from './dates';
import {
  SETUP_INPUT_CLASS,
  SETUP_LABEL_CLASS,
  SetupStepFrame,
  type StepNav,
} from './SetupStepFrame';
import { isAmountText } from './validation';

function StatePensionRecorded({
  settings,
}: {
  settings: PensionForecastSettings;
}) {
  const { t, i18n } = useTranslation();
  const amount = settings.state_pension_annual;
  if (amount === undefined) {
    return (
      <p>
        {t('planSetup.pensions.noStatePension', {
          amount: formatPlanMoney(FULL_NEW_STATE_PENSION_ANNUAL_GBP),
        })}
      </p>
    );
  }
  const asOf = settings.state_pension_as_of;
  return (
    <p>
      {asOf
        ? t('planSetup.pensions.statePensionAsOf', {
            amount: formatPlanMoney(amount),
            date: formatIsoDate(asOf, i18n.language),
          })
        : t('planSetup.pensions.statePension', {
            amount: formatPlanMoney(amount),
          })}
    </p>
  );
}

/** Whether either side's contribution is saved, rather than the page default. */
const contributionsSaved = (settings: PensionForecastSettings) =>
  settings.savings_basis === 'percent' ||
  settings.employer_basis === 'percent' ||
  settings.monthly_savings !== undefined ||
  settings.employer_contribution_monthly !== undefined;

function Recorded({ settings }: { settings: PensionForecastSettings }) {
  const { t } = useTranslation();
  const paid = monthlyContributions(settings);
  const schemes = settings.db_pensions ?? [];
  const amounts = {
    own: formatPlanMoney(paid.own),
    employer: formatPlanMoney(paid.employer),
  };
  return (
    <>
      <p>
        {paid.needsSalary
          ? t('planSetup.pensions.contributionsNeedSalary')
          : contributionsSaved(settings)
            ? t('planSetup.pensions.contributions', amounts)
            : t('planSetup.pensions.contributionsDefault', amounts)}
      </p>
      <p>
        {schemes.length
          ? t('planSetup.pensions.schemes', {
              list: schemes
                .map((s) =>
                  t('pensionForecast.dbPension.entry', {
                    scheme: s.name,
                    amount: formatPlanMoney(s.annual_income_gbp),
                    age: s.normal_retirement_age,
                  })
                )
                .join('; '),
            })
          : t('planSetup.pensions.noSchemes')}
      </p>
      <StatePensionRecorded settings={settings} />
    </>
  );
}

/**
 * Step 5: pensions. Pots are the pension accounts, and contributions are set
 * on Pension Forecast, so they are shown here; defined benefit schemes and the
 * State Pension forecast, with its date, are entered here.
 */
export function PensionsStep({
  record,
  name,
  readOnly,
  nav,
}: {
  record: SetupRecord;
  name: string;
  readOnly: boolean;
  nav: StepNav;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<PensionForecastSettings>({
    db_pensions: record.settings.db_pensions,
  });
  const [amountText, setAmountText] = useState(
    record.settings.state_pension_annual?.toString() ?? ''
  );
  const [asOf, setAsOf] = useState(record.settings.state_pension_as_of ?? '');
  const amount = amountText === '' ? undefined : Number(amountText);
  // YYYY-MM-DD strings sort as dates do, so this compares calendar days
  // without the time-zone shifts of parsing them into Date objects.
  const invalid = !isAmountText(amountText)
    ? t('planSetup.pensions.badAmount')
    : asOf > localDateISO()
      ? t('planSetup.pensions.badDate')
      : asOf && amount === undefined
        ? t('planSetup.pensions.dateNeedsAmount') // a date dates a figure
        : null;
  const confirm = () =>
    saveSettingsPatch(record.owner, {
      db_pensions: draft.db_pensions,
      state_pension_annual: amount,
      state_pension_as_of: asOf || undefined,
    });
  return (
    <SetupStepFrame
      step="pensions"
      nav={nav}
      recorded={<Recorded settings={record.settings} />}
      readOnly={readOnly}
      invalid={invalid}
      onConfirm={confirm}
    >
      <p className="text-sm">
        {t('planSetup.pensions.pots')}{' '}
        <Link to="/pension/forecast" className="font-semibold underline">
          {t('planSetup.links.forecast')}
        </Link>
      </p>
      <DbPensions
        owner={`setup-${record.owner}`}
        name={name}
        settings={draft}
        update={(patch) => setDraft((d) => ({ ...d, ...patch }))}
        loading={false}
        formatMoney={formatPlanMoney}
      />
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="text-sm font-medium">
          {t('planSetup.pensions.statePensionHeading')}
        </legend>
        <div className="space-y-1">
          <label className={SETUP_LABEL_CLASS} htmlFor="setup-state-pension">
            {t('planSetup.pensions.amountLabel')}
          </label>
          <input
            id="setup-state-pension"
            type="number"
            min={0}
            className={SETUP_INPUT_CLASS}
            value={amountText}
            onChange={(e) => setAmountText(e.target.value.trim())}
          />
        </div>
        <div className="space-y-1">
          <label
            className={SETUP_LABEL_CLASS}
            htmlFor="setup-state-pension-date"
          >
            {t('planSetup.pensions.dateLabel')}
          </label>
          <input
            id="setup-state-pension-date"
            type="date"
            max={localDateISO()}
            className={SETUP_INPUT_CLASS}
            value={asOf}
            onChange={(e) => setAsOf(e.target.value)}
          />
        </div>
        <p className="text-xs text-[var(--surface-muted-color)] sm:col-span-2">
          {t('planSetup.pensions.statePensionHelp', {
            amount: formatPlanMoney(FULL_NEW_STATE_PENSION_ANNUAL_GBP),
          })}
        </p>
      </fieldset>
    </SetupStepFrame>
  );
}

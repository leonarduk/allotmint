import { useTranslation } from 'react-i18next';
import type { PensionForecastSettings } from '../api';
import { usePensionNumberFields } from '../hooks/usePensionNumberFields';
import { monthlyContributions } from '../utils/pensionContributions';
import {
  DEFAULT_EMPLOYER_PERCENT,
  DEFAULT_SAVINGS_PERCENT,
} from '../utils/pensionDefaults';
import { PENSION_MONTHLY_ALLOWANCE_GBP } from '../utils/ukPensionFigures';
import { SliderControl } from './SliderControl';

const INPUT_CLASS =
  'w-full rounded-md border border-[var(--surface-card-border)] px-3 py-2 text-sm shadow-sm focus:border-[var(--surface-muted-color)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]';
const NOTE_CLASS = 'text-xs text-[var(--surface-muted-color)]';

const SIDES = {
  own: {
    basis: 'savings_basis',
    percent: 'savings_percent',
    amount: 'monthly_savings',
    fallback: DEFAULT_SAVINGS_PERCENT,
  },
  employer: {
    basis: 'employer_basis',
    percent: 'employer_percent',
    amount: 'employer_contribution_monthly',
    fallback: DEFAULT_EMPLOYER_PERCENT,
  },
} as const;

type Props = {
  side: keyof typeof SIDES;
  owner: string;
  name: string;
  /** Id and label of the monthly amount slider. */
  id: string;
  label: string;
  helper?: string;
  settings: PensionForecastSettings;
  update: (patch: PensionForecastSettings) => void;
  formatMoney: (value: number) => string;
};

/** One pension contribution, entered as £ a month or as a % of gross salary. */
export default function ContributionControl(props: Props) {
  const { side, owner, name, settings, update } = props;
  const { t } = useTranslation();
  const { basis } = SIDES[side];
  const percent = settings[basis] === 'percent';
  const inputId = `${owner}-${basis}`;

  return (
    <div className="space-y-2">
      {percent ? <PercentInput {...props} /> : <AmountSlider {...props} />}
      <select
        id={inputId}
        aria-label={t(`pensionForecast.contribution.${side}Basis`, { name })}
        className="rounded-md border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] px-2 py-1 text-xs text-[var(--surface-card-color)]"
        value={percent ? 'percent' : 'amount'}
        onChange={(event) =>
          update({
            [basis]: event.target.value === 'percent' ? 'percent' : undefined,
          })
        }
      >
        <option value="amount">
          {t('pensionForecast.contribution.amount')}
        </option>
        <option value="percent">
          {t('pensionForecast.contribution.percent')}
        </option>
      </select>
    </div>
  );
}

/** The slider stops at whatever the other contribution leaves of the allowance. */
function AmountSlider(props: Props) {
  const { side, settings, update, formatMoney } = props;
  const paid = monthlyContributions(settings);
  const other = side === 'own' ? paid.employer : paid.own;
  return (
    <SliderControl
      id={props.id}
      label={props.label}
      min={0}
      max={PENSION_MONTHLY_ALLOWANCE_GBP}
      step={50}
      value={paid[side]}
      onChange={(value) =>
        update({
          [SIDES[side].amount]: Math.max(
            0,
            Math.floor(Math.min(value, PENSION_MONTHLY_ALLOWANCE_GBP - other))
          ),
        })
      }
      formatValue={formatMoney}
      getValueText={formatMoney}
      helper={props.helper}
    />
  );
}

function PercentInput(props: Props) {
  const { side, owner, name, settings, update, formatMoney } = props;
  const { t } = useTranslation();
  const fields = usePensionNumberFields(owner, settings, update);
  const { percent, fallback } = SIDES[side];
  const paid = monthlyContributions(settings);
  const id = `${owner}-${percent}`;

  return (
    <div className="space-y-2">
      <label
        className="block text-sm font-medium text-[var(--surface-muted-color)]"
        htmlFor={id}
      >
        {t(`pensionForecast.contribution.${side}Percent`, { name })}
      </label>
      <input
        id={id}
        type="number"
        min={0}
        max={100}
        step="any"
        className={INPUT_CLASS}
        value={fields.text(percent, fallback)}
        onChange={(event) => fields.onInput(percent, event.target.value)}
      />
      <p className={NOTE_CLASS}>
        {settings.current_salary_annual === undefined
          ? t('pensionForecast.contribution.needsSalary')
          : t('pensionForecast.contribution.equals', {
              amount: formatMoney(paid[side]),
            })}
        {paid.capped && ` ${t('pensionForecast.contribution.capped')}`}
      </p>
    </div>
  );
}

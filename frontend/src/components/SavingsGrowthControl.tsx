import { useTranslation } from 'react-i18next';
import {
  SAVINGS_GROWTH_RATES,
  savingsGrowthText,
} from '../utils/savingsGrowth';

type Props = {
  /** Yearly rate before inflation; undefined holds savings flat. */
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  disabled: boolean;
};

/** Chooses how ISAs and other savings grow in the cashflow (#12057). */
export default function SavingsGrowthControl({
  value,
  onChange,
  disabled,
}: Props) {
  const { t } = useTranslation();
  // A rate saved elsewhere stays visible rather than reading as flat.
  const rates =
    value === undefined || SAVINGS_GROWTH_RATES.includes(value)
      ? SAVINGS_GROWTH_RATES
      : [...SAVINGS_GROWTH_RATES, value].sort((a, b) => a - b);
  return (
    <div className="space-y-2">
      <label
        className="block text-sm font-medium text-[var(--surface-muted-color)]"
        htmlFor="savings-growth"
      >
        {t('pensionForecast.savingsGrowth.label')}
      </label>
      <select
        id="savings-growth"
        value={value ?? ''}
        disabled={disabled}
        onChange={(event) =>
          onChange(
            event.target.value === '' ? undefined : Number(event.target.value)
          )
        }
        aria-describedby="savings-growth-note"
        className="w-full rounded-md border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] px-3 py-2 text-sm text-[var(--surface-card-color)]"
      >
        <option value="">{t('pensionForecast.savingsGrowth.flatOption')}</option>
        {rates.map((rate) => (
          <option key={rate} value={rate}>
            {t('pensionForecast.savingsGrowth.rateOption', { rate })}
          </option>
        ))}
      </select>
      <p
        id="savings-growth-note"
        data-testid="savings-growth-note"
        className="text-xs text-[var(--surface-muted-color)]"
      >
        {savingsGrowthText(t, value)}
      </p>
    </div>
  );
}

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PensionDrawdownSettings } from '../api';
import { MAX_TAX_FREE_YEARS, resolveDrawdown } from '../utils/drawdown';

type Props = {
  saved: PensionDrawdownSettings | undefined;
  update: (next: PensionDrawdownSettings) => void;
  /** True until everyone's saved settings have arrived. */
  loading: boolean;
};

const INPUT =
  'w-full rounded-md border border-[var(--surface-card-border)] px-3 py-2 text-sm shadow-sm focus:border-[var(--surface-muted-color)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]';
const LABEL = 'block text-sm font-medium text-[var(--surface-muted-color)]';

/**
 * A number box that keeps what is typed, and saves only a valid number, so a
 * cleared box does not snap back to the default mid-edit.
 */
function NumberBox({
  id,
  label,
  value,
  min,
  max,
  disabled,
  onValid,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max?: number;
  disabled: boolean;
  onValid: (value: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <div className="space-y-1">
      <label className={LABEL} htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type="number"
        min={min}
        max={max}
        className={INPUT}
        disabled={disabled}
        value={text ?? String(value)}
        onChange={(event) => {
          setText(event.target.value);
          const next = Number(event.target.value);
          if (event.target.value !== '' && Number.isFinite(next)) {
            if (next >= min && (max === undefined || next <= max)) {
              onValid(next);
            }
          }
        }}
        onBlur={() => setText(null)}
      />
    </div>
  );
}

/** How the household takes tax-free cash and in what order it spends. */
export default function DrawdownStrategy({ saved, update, loading }: Props) {
  const { t } = useTranslation();
  const drawdown = resolveDrawdown(saved);
  const staged = drawdown.taxFreeCash === 'staged';
  const choose = (patch: PensionDrawdownSettings) =>
    update({ ...saved, ...patch });
  const radio = (
    name: 'tax_free_cash' | 'order',
    value: string,
    checked: boolean,
    label: string
  ) => (
    <label className="flex items-start gap-2 text-sm text-[var(--surface-card-color)]">
      <input
        type="radio"
        name={`drawdown-${name}`}
        className="mt-1"
        checked={checked}
        disabled={loading}
        onChange={() => choose({ [name]: value } as PensionDrawdownSettings)}
      />
      <span>{label}</span>
    </label>
  );
  return (
    <fieldset className="space-y-4 rounded-2xl border border-[var(--surface-card-border)] p-4">
      <legend className="px-1 text-sm font-semibold text-[var(--surface-card-color)]">
        {t('pensionForecast.drawdown.heading')}
      </legend>
      <div className="space-y-2" role="radiogroup">
        <p className={LABEL}>{t('pensionForecast.drawdown.taxFreeCash')}</p>
        {radio(
          'tax_free_cash',
          'with_withdrawals',
          !staged,
          t('pensionForecast.drawdown.withWithdrawals')
        )}
        {radio(
          'tax_free_cash',
          'staged',
          staged,
          t('pensionForecast.drawdown.staged')
        )}
        {staged && (
          <NumberBox
            id="drawdown-years"
            label={t('pensionForecast.drawdown.years')}
            value={drawdown.taxFreeYears}
            min={1}
            max={MAX_TAX_FREE_YEARS}
            disabled={loading}
            onValid={(years) => choose({ tax_free_years: Math.round(years) })}
          />
        )}
      </div>
      <div className="space-y-2" role="radiogroup">
        <p className={LABEL}>{t('pensionForecast.drawdown.order')}</p>
        {radio(
          'order',
          'savings_first',
          drawdown.order === 'savings_first',
          t('pensionForecast.drawdown.savingsFirst')
        )}
        {radio(
          'order',
          'allowance_first',
          drawdown.order === 'allowance_first',
          t('pensionForecast.drawdown.allowanceFirst')
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <NumberBox
          id="drawdown-personal-allowance"
          label={t('pensionForecast.drawdown.personalAllowance')}
          value={drawdown.personalAllowance}
          min={0}
          disabled={loading}
          onValid={(value) => choose({ personal_allowance: value })}
        />
        <NumberBox
          id="drawdown-lump-sum-allowance"
          label={t('pensionForecast.drawdown.lumpSumAllowance')}
          value={drawdown.lumpSumAllowance}
          min={0}
          disabled={loading}
          onValid={(value) => choose({ lump_sum_allowance: value })}
        />
      </div>
      <p className="text-xs text-[var(--surface-muted-color)]">
        {t('pensionForecast.drawdown.helper')}
      </p>
    </fieldset>
  );
}

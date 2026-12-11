import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  PensionForecastSettings,
  PensionLumpSum,
  PensionProfileResponse,
} from '../api';
import { usePensionNumberFields } from '../hooks/usePensionNumberFields';
import { monthlyContributions } from '../utils/pensionContributions';
import { DEFAULT_PENSION_METHOD } from '../utils/pensionDefaults';
import DbPensions from './DbPensions';
import AnnuityFields from './AnnuityFields';
import OtherIncomeFields from './OtherIncomeFields';
import GlossaryTerm from './GlossaryTerm';
import {
  PENSION_METHODS,
  takeHomePay,
  type PensionMethod,
} from '../utils/takeHomePay';

const INPUT_CLASS =
  'w-full rounded-md border border-[var(--surface-card-border)] px-3 py-2 text-sm shadow-sm focus:border-[var(--surface-muted-color)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]';
const LABEL_CLASS =
  'block text-sm font-medium text-[var(--surface-muted-color)]';
const MAX_YEARS_AHEAD = 80;

type Props = {
  owner: string;
  name: string;
  settings: PensionForecastSettings;
  update: (patch: PensionForecastSettings) => void;
  /** Decides whether National Insurance is still due. */
  profile: PensionProfileResponse | null;
  /** True until the saved list has arrived, so it cannot be replaced unseen. */
  loading: boolean;
  formatMoney: (value: number) => string;
  /** Explain the pension payment methods, once per page (#12132). */
  showTerms?: boolean;
};

/** One person's pay before retirement, and expected lump sums. */
export default function PersonCashFields(props: Props) {
  const { owner, name, settings, update } = props;
  const { t } = useTranslation();
  const fields = usePensionNumberFields(owner, settings, update);

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <label
          className={LABEL_CLASS}
          htmlFor={`${owner}-current_salary_annual`}
        >
          {t('pensionForecast.cash.salary', { name })}
        </label>
        <input
          id={`${owner}-current_salary_annual`}
          type="number"
          min={0}
          className={INPUT_CLASS}
          value={fields.text('current_salary_annual', undefined)}
          onChange={(event) =>
            fields.onInput('current_salary_annual', event.target.value)
          }
        />
        <p className="text-xs text-[var(--surface-muted-color)]">
          {t('pensionForecast.cash.helper')}
        </p>
      </div>
      <PayDeductions {...props} />
      {/* Keyed so a half-typed scheme never carries over to another owner. */}
      <DbPensions key={`db-${owner}`} {...props} />
      <AnnuityFields key={`annuity-${owner}`} {...props} />
      <OtherIncomeFields key={`other-${owner}`} {...props} />
      {/* Keyed so a half-typed entry never carries over to another owner. */}
      <LumpSums key={owner} {...props} />
    </div>
  );
}

/** How the contribution is taken, and what that leaves of this year's salary. */
function PayDeductions(props: Props) {
  const { owner, name, settings, update, loading, profile } = props;
  const { t } = useTranslation();
  const method = settings.pension_method ?? DEFAULT_PENSION_METHOD;
  const gross = settings.current_salary_annual;
  const pay =
    gross === undefined
      ? null
      : takeHomePay({
          gross,
          contribution: monthlyContributions(settings).own * 12,
          method,
          paysNationalInsurance:
            !profile || profile.current_age < profile.state_pension_age,
          year: new Date().getFullYear(),
        });

  return (
    <div className="space-y-2">
      <label className={LABEL_CLASS} htmlFor={`${owner}-pension-method`}>
        {t('pensionForecast.cash.method', { name })}
      </label>
      <select
        id={`${owner}-pension-method`}
        className={INPUT_CLASS}
        value={method}
        disabled={loading}
        onChange={(event) =>
          update({ pension_method: event.target.value as PensionMethod })
        }
      >
        {PENSION_METHODS.map((id) => (
          <option key={id} value={id}>
            {t(`pensionForecast.cash.methods.${id}`)}
          </option>
        ))}
      </select>
      {props.showTerms && (
        <p className="flex flex-wrap gap-x-3 text-xs text-[var(--surface-muted-color)]">
          {PENSION_METHODS.map((id) => (
            <GlossaryTerm key={id} id={id.replace(/_/g, '-')} named />
          ))}
        </p>
      )}
      {pay && (
        <p className="text-sm text-[var(--surface-card-color)]">
          {t('pensionForecast.cash.takeHome', {
            takeHome: props.formatMoney(pay.takeHome),
            monthly: props.formatMoney(pay.takeHome / 12),
            pension: props.formatMoney(pay.pension),
            tax: props.formatMoney(pay.incomeTax),
            ni: props.formatMoney(pay.nationalInsurance),
          })}
        </p>
      )}
    </div>
  );
}

function LumpSums({
  owner,
  name,
  settings,
  update,
  loading,
  formatMoney,
}: Props) {
  const { t } = useTranslation();
  const currentYear = new Date().getFullYear();
  const [year, setYear] = useState('');
  const [amount, setAmount] = useState('');
  const [label, setLabel] = useState('');
  const saved = settings.lump_sums ?? [];
  const valid =
    Number.isInteger(Number(year)) &&
    Number(year) >= currentYear &&
    Number(year) <= currentYear + MAX_YEARS_AHEAD &&
    Number(amount) > 0;

  const save = (next: PensionLumpSum[]) =>
    update({ lump_sums: next.length ? next : undefined });
  const add = () => {
    if (!valid || loading) return;
    const entry = { year: Number(year), amount: Number(amount), label };
    save([...saved, entry].sort((a, b) => a.year - b.year));
    setYear('');
    setAmount('');
    setLabel('');
  };
  // Enter adds the entry instead of running the surrounding forecast form.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    add();
  };
  const inputs = [
    { key: 'lumpYear', type: 'number', value: year, set: setYear },
    { key: 'lumpAmount', type: 'number', value: amount, set: setAmount },
    { key: 'lumpLabel', type: 'text', value: label, set: setLabel },
  ] as const;

  return (
    <div className="space-y-2">
      <p className={LABEL_CLASS}>
        {t('pensionForecast.cash.lumpHeading', { name })}
      </p>
      {saved.map((lump, index) => (
        <div
          key={`${lump.year}-${index}`}
          className="flex items-center justify-between gap-3 text-sm text-[var(--surface-card-color)]"
        >
          <span>
            {lump.year}: {formatMoney(lump.amount)} {lump.label}
          </span>
          <button
            type="button"
            disabled={loading}
            className="text-xs underline"
            aria-label={t('pensionForecast.cash.removeLabel', {
              name,
              year: lump.year,
            })}
            onClick={() => save(saved.filter((_, i) => i !== index))}
          >
            {t('pensionForecast.cash.remove')}
          </button>
        </div>
      ))}
      <div className="grid gap-2 sm:grid-cols-[1fr_1fr_2fr_auto] sm:items-end">
        {inputs.map((input) => (
          <div key={input.key} className="space-y-1">
            <label
              className="block text-xs text-[var(--surface-muted-color)]"
              htmlFor={`${owner}-${input.key}`}
            >
              {t(`pensionForecast.cash.${input.key}`, { name })}
            </label>
            <input
              id={`${owner}-${input.key}`}
              type={input.type}
              maxLength={100}
              className={INPUT_CLASS}
              value={input.value}
              onChange={(event) => input.set(event.target.value)}
              onKeyDown={onKeyDown}
            />
          </div>
        ))}
        <button
          type="button"
          onClick={add}
          disabled={!valid || loading}
          className="rounded-full border border-[var(--surface-card-border)] px-4 py-2 text-sm font-medium text-[var(--surface-card-color)] disabled:opacity-50"
          aria-label={t('pensionForecast.cash.addLabel', { name })}
        >
          {t('pensionForecast.cash.add')}
        </button>
      </div>
    </div>
  );
}

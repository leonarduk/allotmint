import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { PensionDbScheme, PensionForecastSettings } from '../api';

const MAX_SCHEMES = 20;
const MAX_START_AGE = 100;
const MAX_SURVIVOR_PCT = 100;
const INPUT_CLASS =
  'w-full rounded-md border border-[var(--surface-card-border)] px-3 py-2 text-sm shadow-sm focus:border-[var(--surface-muted-color)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]';

type Props = {
  owner: string;
  name: string;
  settings: PensionForecastSettings;
  update: (patch: PensionForecastSettings) => void;
  /** True until the saved list has arrived, so it cannot be replaced unseen. */
  loading: boolean;
  formatMoney: (value: number) => string;
};

function NewScheme({
  owner,
  name,
  disabled,
  onAdd,
}: {
  owner: string;
  name: string;
  disabled: boolean;
  onAdd: (scheme: PensionDbScheme) => void;
}) {
  const { t } = useTranslation();
  const [scheme, setScheme] = useState('');
  const [income, setIncome] = useState('');
  const [age, setAge] = useState('');
  // Optional: blank pays nothing to a surviving partner (#12097).
  const [survivor, setSurvivor] = useState('');
  const startAge = Number(age);
  const survivorPct = Number(survivor);
  const valid =
    !disabled &&
    scheme.trim() !== '' &&
    Number(income) > 0 &&
    Number.isInteger(startAge) &&
    startAge > 0 &&
    startAge <= MAX_START_AGE &&
    (survivor === '' || (survivorPct >= 0 && survivorPct <= MAX_SURVIVOR_PCT));

  const add = () => {
    if (!valid) return;
    onAdd({
      name: scheme.trim(),
      annual_income_gbp: Number(income),
      normal_retirement_age: startAge,
      ...(survivor === '' ? {} : { survivor_pct: survivorPct }),
    });
    setScheme('');
    setIncome('');
    setAge('');
    setSurvivor('');
  };
  // Enter adds the scheme instead of running the surrounding forecast form.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    add();
  };
  const inputs = [
    { key: 'schemeName', type: 'text', value: scheme, set: setScheme },
    { key: 'income', type: 'number', value: income, set: setIncome },
    { key: 'startAge', type: 'number', value: age, set: setAge },
    { key: 'survivorPct', type: 'number', value: survivor, set: setSurvivor },
  ] as const;

  return (
    <div className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr_1fr_auto] sm:items-end">
      {inputs.map((input) => (
        <div key={input.key} className="space-y-1">
          <label
            className="block text-xs text-[var(--surface-muted-color)]"
            htmlFor={`${owner}-db-${input.key}`}
          >
            {t(`pensionForecast.dbPension.${input.key}`, { name })}
          </label>
          <input
            id={`${owner}-db-${input.key}`}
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
        disabled={!valid}
        className="rounded-full border border-[var(--surface-card-border)] px-4 py-2 text-sm font-medium text-[var(--surface-card-color)] disabled:opacity-50"
        aria-label={t('pensionForecast.dbPension.addLabel', { name })}
      >
        {t('pensionForecast.cash.add')}
      </button>
    </div>
  );
}

/** One person's defined benefit pensions, each paid from its own age. */
export default function DbPensions(props: Props) {
  const { owner, name, settings, update, loading, formatMoney } = props;
  const { t } = useTranslation();
  const saved = settings.db_pensions ?? [];
  const save = (next: PensionDbScheme[]) =>
    update({ db_pensions: next.length ? next : undefined });

  return (
    <div className="space-y-2">
      <p className="block text-sm font-medium text-[var(--surface-muted-color)]">
        {t('pensionForecast.dbPension.heading', { name })}
      </p>
      {saved.map((scheme, index) => (
        <div
          key={`${scheme.name}-${index}`}
          className="flex items-center justify-between gap-3 text-sm text-[var(--surface-card-color)]"
        >
          <span>
            {t(
              scheme.survivor_pct
                ? 'pensionForecast.dbPension.entrySurvivor'
                : 'pensionForecast.dbPension.entry',
              {
                scheme: scheme.name,
                amount: formatMoney(scheme.annual_income_gbp),
                age: scheme.normal_retirement_age,
                pct: scheme.survivor_pct,
              }
            )}
          </span>
          <button
            type="button"
            disabled={loading}
            className="text-xs underline"
            aria-label={t('pensionForecast.dbPension.removeLabel', {
              name,
              scheme: scheme.name,
            })}
            onClick={() => save(saved.filter((_, i) => i !== index))}
          >
            {t('pensionForecast.cash.remove')}
          </button>
        </div>
      ))}
      <NewScheme
        owner={owner}
        name={name}
        disabled={loading || saved.length >= MAX_SCHEMES}
        onAdd={(scheme) => save([...saved, scheme])}
      />
      <p className="text-xs text-[var(--surface-muted-color)]">
        {t('pensionForecast.dbPension.helper')}
      </p>
    </div>
  );
}

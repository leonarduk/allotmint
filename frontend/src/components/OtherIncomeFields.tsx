import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { PensionForecastSettings, PensionOtherIncome } from '../api';

const INPUT_CLASS =
  'w-full rounded-md border border-[var(--surface-card-border)] px-3 py-2 text-sm shadow-sm focus:border-[var(--surface-muted-color)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]';
const FIELD_LABEL = 'block text-xs text-[var(--surface-muted-color)]';
const TYPES = ['earnings', 'taxable', 'tax_free'] as const;
const MAX_YEARS_AHEAD = 80;
/** Matches the backend's limit on each contribution. */
const MAX_CONTRIBUTION = 60_000;
const MAX_LINES = 20;

type Props = {
  owner: string;
  name: string;
  settings: PensionForecastSettings;
  update: (patch: PensionForecastSettings) => void;
  /** True until the saved list has arrived, so it cannot be replaced unseen. */
  loading: boolean;
  formatMoney: (value: number) => string;
};

type Draft = {
  label: string;
  amount: string;
  type: PensionOtherIncome['type'];
  start: string;
  end: string;
  own: string;
  employer: string;
};

const EMPTY: Draft = {
  label: '',
  amount: '',
  type: 'earnings',
  start: '',
  end: '',
  own: '',
  employer: '',
};

const optional = (text: string) => (text === '' ? undefined : Number(text));

function isValid(draft: Draft): boolean {
  const currentYear = new Date().getFullYear();
  const yearOk = (text: string) =>
    text === '' ||
    (Number.isInteger(Number(text)) &&
      Number(text) >= currentYear &&
      Number(text) <= currentYear + MAX_YEARS_AHEAD);
  const contributionOk = (text: string) =>
    text === '' || (Number(text) >= 0 && Number(text) <= MAX_CONTRIBUTION);
  return (
    draft.label.trim() !== '' &&
    Number(draft.amount) > 0 &&
    yearOk(draft.start) &&
    yearOk(draft.end) &&
    (draft.start === '' ||
      draft.end === '' ||
      Number(draft.end) >= Number(draft.start)) &&
    contributionOk(draft.own) &&
    contributionOk(draft.employer)
  );
}

/** The saved form of a draft; contributions belong to earnings only. */
function toItem(draft: Draft): PensionOtherIncome {
  const earnings = draft.type === 'earnings';
  const own = earnings ? optional(draft.own) : undefined;
  const employer = earnings ? optional(draft.employer) : undefined;
  const start = optional(draft.start);
  const end = optional(draft.end);
  return {
    label: draft.label.trim(),
    amount: Number(draft.amount),
    type: draft.type,
    ...(start === undefined ? {} : { start_year: start }),
    ...(end === undefined ? {} : { end_year: end }),
    ...(own ? { contribution_annual: own } : {}),
    ...(employer ? { employer_contribution_annual: employer } : {}),
  };
}

/** One saved line, with when it is received and what it pays into the pot. */
function SavedLine({
  item,
  formatMoney,
}: {
  item: PensionOtherIncome;
  formatMoney: Props['formatMoney'];
}) {
  const { t } = useTranslation();
  const when =
    item.start_year == null
      ? item.end_year == null
        ? 'always'
        : 'until'
      : item.end_year == null
        ? 'from'
        : 'between';
  const paidIn =
    (item.contribution_annual ?? 0) + (item.employer_contribution_annual ?? 0);
  return (
    <span>
      {t('pensionForecast.otherIncome.entry', {
        label: item.label,
        amount: formatMoney(item.amount),
        type: t(`pensionForecast.otherIncome.types.${item.type}`),
        when: t(`pensionForecast.otherIncome.when.${when}`, {
          start: item.start_year,
          end: item.end_year,
        }),
      })}
      {paidIn > 0 && (
        <span className={FIELD_LABEL}>
          {t('pensionForecast.otherIncome.paidIn', {
            amount: formatMoney(paidIn),
          })}
        </span>
      )}
    </span>
  );
}

/** One person's income other than pensions and salary (#12127). */
export default function OtherIncomeFields({
  owner,
  name,
  settings,
  update,
  loading,
  formatMoney,
}: Props) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const saved = settings.other_income ?? [];
  const valid = isValid(draft) && saved.length < MAX_LINES;

  const save = (next: PensionOtherIncome[]) =>
    update({ other_income: next.length ? next : undefined });
  const add = () => {
    if (!valid || loading) return;
    save([...saved, toItem(draft)]);
    setDraft(EMPTY);
  };
  // Enter adds the line instead of running the surrounding forecast form.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    add();
  };
  const field = (key: keyof Draft, type: 'text' | 'number') => (
    <div className="space-y-1">
      <label className={FIELD_LABEL} htmlFor={`${owner}-other-${key}`}>
        {t(`pensionForecast.otherIncome.${key}`, { name })}
      </label>
      <input
        id={`${owner}-other-${key}`}
        type={type}
        min={type === 'number' ? 0 : undefined}
        maxLength={100}
        className={INPUT_CLASS}
        value={draft[key]}
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
        onKeyDown={onKeyDown}
      />
    </div>
  );

  return (
    <div className="space-y-2">
      <p className="block text-sm font-medium text-[var(--surface-muted-color)]">
        {t('pensionForecast.otherIncome.heading', { name })}
      </p>
      <p className="text-xs text-[var(--surface-muted-color)]">
        {t('pensionForecast.otherIncome.helper')}
      </p>
      {saved.map((item, index) => (
        <div
          key={`${item.label}-${index}`}
          className="flex items-center justify-between gap-3 text-sm text-[var(--surface-card-color)]"
        >
          <SavedLine item={item} formatMoney={formatMoney} />
          <button
            type="button"
            disabled={loading}
            className="text-xs underline"
            aria-label={t('pensionForecast.otherIncome.removeLabel', {
              name,
              label: item.label,
            })}
            onClick={() => save(saved.filter((_, i) => i !== index))}
          >
            {t('pensionForecast.cash.remove')}
          </button>
        </div>
      ))}
      <div className="grid gap-2 sm:grid-cols-2">
        {field('label', 'text')}
        {field('amount', 'number')}
        <div className="space-y-1 sm:col-span-2">
          <label className={FIELD_LABEL} htmlFor={`${owner}-other-type`}>
            {t('pensionForecast.otherIncome.type', { name })}
          </label>
          <select
            id={`${owner}-other-type`}
            className={INPUT_CLASS}
            value={draft.type}
            onChange={(event) =>
              setDraft({
                ...draft,
                type: event.target.value as Draft['type'],
              })
            }
          >
            {TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`pensionForecast.otherIncome.types.${type}`)}
              </option>
            ))}
          </select>
        </div>
        {field('start', 'number')}
        {field('end', 'number')}
        {draft.type === 'earnings' && (
          <>
            {field('own', 'number')}
            {field('employer', 'number')}
            <p className={`${FIELD_LABEL} sm:col-span-2`}>
              {t('pensionForecast.otherIncome.contributionHelper')}
            </p>
          </>
        )}
      </div>
      <button
        type="button"
        onClick={add}
        disabled={!valid || loading}
        className="rounded-full border border-[var(--surface-card-border)] px-4 py-2 text-sm font-medium text-[var(--surface-card-color)] disabled:opacity-50"
        aria-label={t('pensionForecast.otherIncome.addLabel', { name })}
      >
        {t('pensionForecast.cash.add')}
      </button>
    </div>
  );
}

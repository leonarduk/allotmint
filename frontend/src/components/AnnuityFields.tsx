import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { PensionAnnuity, PensionForecastSettings } from '../api';
import { useAnnuityText } from '../hooks/useAnnuityText';

const MIN_AGE = 55;
const MAX_AGE = 100;
const MAX_INCREASE_PCT = 20;
const MAX_JOINT_LIFE_PCT = 100;
const INPUT_CLASS =
  'w-full rounded-md border border-[var(--surface-card-border)] px-3 py-2 text-sm shadow-sm focus:border-[var(--surface-muted-color)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]';
const LABEL_CLASS = 'block text-xs text-[var(--surface-muted-color)]';

type Props = {
  owner: string;
  name: string;
  settings: PensionForecastSettings;
  update: (patch: PensionForecastSettings) => void;
  /** True until the saved annuity has arrived. */
  loading: boolean;
  formatMoney: (value: number) => string;
};

type Draft = {
  price: string;
  amount: string;
  startAge: string;
  increase: PensionAnnuity['increase'];
  pct: string;
  taxFree: string;
  /** Blank is a single-life annuity (#12097). */
  jointLife: string;
};

const EMPTY: Draft = {
  price: '',
  amount: '',
  startAge: '',
  increase: 'none',
  pct: '',
  taxFree: '',
  jointLife: '',
};

/** The annuity the draft describes, or null while it is incomplete. */
function fromDraft(draft: Draft): PensionAnnuity | null {
  const price = Number(draft.price);
  const amount = Number(draft.amount);
  const age = Number(draft.startAge);
  const pct = Number(draft.pct);
  const fixed = draft.increase === 'fixed';
  const taxFree = Number(draft.taxFree);
  const jointLife = Number(draft.jointLife);
  const valid =
    taxFree >= 0 &&
    jointLife >= 0 &&
    jointLife <= MAX_JOINT_LIFE_PCT &&
    price > 0 &&
    amount > 0 &&
    Number.isInteger(age) &&
    age >= MIN_AGE &&
    age <= MAX_AGE &&
    (!fixed || (draft.pct !== '' && pct >= 0 && pct <= MAX_INCREASE_PCT));
  if (!valid) return null;
  return {
    price_gbp: price,
    annual_income_gbp: amount,
    start_age: age,
    increase: draft.increase,
    ...(fixed ? { increase_pct: pct } : {}),
    ...(draft.taxFree === '' ? {} : { tax_free_cash_gbp: taxFree }),
    ...(draft.jointLife === '' ? {} : { joint_life_pct: jointLife }),
  };
}

function NewAnnuity({
  owner,
  name,
  update,
  loading,
}: Pick<Props, 'owner' | 'name' | 'update' | 'loading'>) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const annuity = fromDraft(draft);
  const add = () => {
    if (annuity && !loading) update({ annuity });
  };
  // Enter adds the annuity instead of running the surrounding forecast form.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    add();
  };
  const number = (
    key: 'price' | 'amount' | 'startAge' | 'pct' | 'taxFree' | 'jointLife'
  ) => (
    <div className="space-y-1">
      <label className={LABEL_CLASS} htmlFor={`${owner}-annuity-${key}`}>
        {t(
          `pensionForecast.annuity.${key === 'taxFree' ? 'taxFreeInput' : key}`,
          { name }
        )}
      </label>
      <input
        id={`${owner}-annuity-${key}`}
        type="number"
        min={0}
        className={INPUT_CLASS}
        value={draft[key]}
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
        onKeyDown={onKeyDown}
      />
    </div>
  );
  return (
    <div className="grid gap-2 sm:grid-cols-2 sm:items-end">
      {number('price')}
      {number('amount')}
      {number('startAge')}
      <div className="space-y-1">
        <label className={LABEL_CLASS} htmlFor={`${owner}-annuity-increase`}>
          {t('pensionForecast.annuity.increase', { name })}
        </label>
        <select
          id={`${owner}-annuity-increase`}
          className={INPUT_CLASS}
          value={draft.increase}
          onChange={(event) =>
            setDraft({
              ...draft,
              increase: event.target.value as Draft['increase'],
            })
          }
        >
          <option value="none">{t('pensionForecast.annuity.none')}</option>
          <option value="fixed">
            {t('pensionForecast.annuity.fixedOption')}
          </option>
          <option value="inflation">
            {t('pensionForecast.annuity.inflation')}
          </option>
        </select>
      </div>
      {draft.increase === 'fixed' && number('pct')}
      {number('taxFree')}
      {number('jointLife')}
      <button
        type="button"
        onClick={add}
        disabled={!annuity || loading}
        className="rounded-full border border-[var(--surface-card-border)] px-4 py-2 text-sm font-medium text-[var(--surface-card-color)] disabled:opacity-50"
        aria-label={t('pensionForecast.annuity.addLabel', { name })}
      >
        {t('pensionForecast.annuity.add')}
      </button>
    </div>
  );
}

/** One person's optional annuity: off until added. */
export default function AnnuityFields(props: Props) {
  const { name, settings, update, loading, formatMoney } = props;
  const { t } = useTranslation();
  const describe = useAnnuityText();
  const saved = settings.annuity;
  return (
    <div className="space-y-2">
      <p className="block text-sm font-medium text-[var(--surface-muted-color)]">
        {t('pensionForecast.annuity.heading', { name })}
      </p>
      {saved ? (
        <div className="flex items-center justify-between gap-3 text-sm text-[var(--surface-card-color)]">
          <span>{describe(saved, formatMoney)}</span>
          <button
            type="button"
            disabled={loading}
            className="text-xs underline"
            aria-label={t('pensionForecast.annuity.removeLabel', { name })}
            onClick={() => update({ annuity: undefined })}
          >
            {t('pensionForecast.cash.remove')}
          </button>
        </div>
      ) : (
        <NewAnnuity {...props} />
      )}
      <p className="text-xs text-[var(--surface-muted-color)]">
        {t('pensionForecast.annuity.helper')}
      </p>
    </div>
  );
}

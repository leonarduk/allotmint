import { useCallback, useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import {
  createProperty,
  deleteProperty,
  getOwners,
  getProperty,
  recordMortgageBalance,
  recordPropertyValuation,
  updateProperty,
} from '../api';
import type {
  MortgageRecord,
  PropertyList,
  PropertyRecord,
  PropertyShare,
} from '../api';
import { useDemoReadOnly } from '../hooks/useDemoReadOnly';
import { money } from '../lib/money';
import { FIELD_CLASS } from './accountFormFields';
import { StepSparkline } from './StepSparkline';

const BUTTON =
  'rounded btn-outline px-3 py-1 text-sm disabled:cursor-not-allowed disabled:opacity-50';
const LABEL = 'mb-1 block text-sm text-[var(--surface-muted-color)]';
const SPLIT_TOLERANCE = 0.01;

type ShareDraft = { owner: string; percent: string };
type MortgageDraft = {
  id?: string;
  lender: string;
  balance: string;
  balanceDate: string;
  rate: string;
  rateType: 'fixed' | 'variable';
  fixedUntil: string;
  termBasis: 'date' | 'months';
  termEnd: string;
  months: string;
  repaymentType: 'repayment' | 'interest_only';
  payment: string;
  overpayment: string;
  liable: ShareDraft[];
};
type Draft = {
  name: string;
  value: string;
  valueDate: string;
  purchasePrice: string;
  purchaseDate: string;
  owners: ShareDraft[];
  mortgages: MortgageDraft[];
};

const todayIso = () => new Date().toISOString().slice(0, 10);
const shareDrafts = (shares: PropertyShare[]): ShareDraft[] =>
  shares.map((s) => ({ owner: s.owner, percent: String(s.percent) }));
const num = (text: string) => (text.trim() === '' ? NaN : Number(text));
const sum = (shares: ShareDraft[]) =>
  shares.reduce((t, s) => t + (Number(s.percent) || 0), 0);

function blankMortgage(owners: ShareDraft[]): MortgageDraft {
  return {
    lender: '',
    balance: '',
    balanceDate: todayIso(),
    rate: '',
    rateType: 'fixed',
    fixedUntil: '',
    termBasis: 'months',
    termEnd: '',
    months: '',
    repaymentType: 'repayment',
    payment: '',
    overpayment: '0',
    liable: owners.map((o) => ({ ...o })),
  };
}

function toDraft(record: PropertyRecord | null, defaultOwner: string): Draft {
  if (!record) {
    return {
      name: '',
      value: '',
      valueDate: todayIso(),
      purchasePrice: '',
      purchaseDate: '',
      owners: [{ owner: defaultOwner, percent: '100' }],
      mortgages: [],
    };
  }
  return {
    name: record.name,
    value: String(record.value_gbp),
    valueDate: record.value_date,
    purchasePrice:
      record.purchase_price_gbp == null
        ? ''
        : String(record.purchase_price_gbp),
    purchaseDate: record.purchase_date ?? '',
    owners: shareDrafts(record.owners),
    mortgages: record.mortgages.map((m) => ({
      id: m.id,
      lender: m.lender,
      balance: String(m.balance_gbp),
      balanceDate: m.balance_date,
      rate: String(m.interest_rate_pct),
      rateType: m.rate_type,
      fixedUntil: m.fixed_until ?? '',
      termBasis: m.term_end_date ? 'date' : 'months',
      termEnd: m.term_end_date ?? '',
      months: m.remaining_months == null ? '' : String(m.remaining_months),
      repaymentType: m.repayment_type,
      payment: String(m.monthly_payment_gbp),
      overpayment: String(m.overpayment_monthly_gbp),
      liable: shareDrafts(m.liable),
    })),
  };
}

const shares = (drafts: ShareDraft[]): PropertyShare[] =>
  drafts.map((d) => ({ owner: d.owner, percent: Number(d.percent) }));

function toRecord(draft: Draft): PropertyRecord {
  return {
    name: draft.name.trim(),
    value_gbp: num(draft.value),
    value_date: draft.valueDate,
    ...(draft.purchasePrice.trim()
      ? { purchase_price_gbp: num(draft.purchasePrice) }
      : {}),
    ...(draft.purchaseDate ? { purchase_date: draft.purchaseDate } : {}),
    owners: shares(draft.owners),
    mortgages: draft.mortgages.map((m): MortgageRecord => ({
      // The id lets the server keep this mortgage's balance history on save.
      ...(m.id ? { id: m.id } : {}),
      lender: m.lender.trim(),
      balance_gbp: num(m.balance),
      balance_date: m.balanceDate,
      interest_rate_pct: num(m.rate),
      rate_type: m.rateType,
      ...(m.rateType === 'fixed' && m.fixedUntil
        ? { fixed_until: m.fixedUntil }
        : {}),
      ...(m.termBasis === 'date'
        ? { term_end_date: m.termEnd }
        : { remaining_months: num(m.months) }),
      repayment_type: m.repaymentType,
      monthly_payment_gbp: num(m.payment),
      overpayment_monthly_gbp: m.overpayment.trim() ? num(m.overpayment) : 0,
      liable: shares(m.liable),
    })),
  };
}

type SplitProps = {
  legend: string;
  idPrefix: string;
  owners: string[];
  value: ShareDraft[];
  onChange: (next: ShareDraft[]) => void;
};

/** Pick owners and their percentages; the total is shown so a wrong split is obvious. */
function SplitEditor({
  legend,
  idPrefix,
  owners,
  value,
  onChange,
}: SplitProps) {
  const { t } = useTranslation();
  const total = sum(value);
  const ok = Math.abs(total - 100) <= SPLIT_TOLERANCE;
  const unused = owners.filter((o) => !value.some((v) => v.owner === o));
  const set = (index: number, patch: Partial<ShareDraft>) =>
    onChange(value.map((v, i) => (i === index ? { ...v, ...patch } : v)));
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm text-[var(--surface-muted-color)]">
        {legend}
      </legend>
      {value.map((share, index) => (
        <div key={index} className="flex flex-wrap items-center gap-2">
          <select
            aria-label={`${legend}: ${t('property.owner')} ${index + 1}`}
            value={share.owner}
            onChange={(e) => set(index, { owner: e.target.value })}
            className={`${FIELD_CLASS} !w-auto`}
          >
            {owners.map((o) => (
              <option
                key={o}
                value={o}
                disabled={o !== share.owner && value.some((v) => v.owner === o)}
              >
                {o}
              </option>
            ))}
          </select>
          <input
            id={`${idPrefix}-pct-${index}`}
            aria-label={`${legend}: ${share.owner} %`}
            type="number"
            min="0"
            max="100"
            step="any"
            value={share.percent}
            onChange={(e) => set(index, { percent: e.target.value })}
            className={`${FIELD_CLASS} !w-24`}
          />
          <span aria-hidden="true">%</span>
          {value.length > 1 && (
            <button
              type="button"
              className="underline text-sm"
              onClick={() => onChange(value.filter((_, i) => i !== index))}
            >
              {t('property.removeOwner')}
            </button>
          )}
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {unused.length > 0 && (
          <button
            type="button"
            className="underline"
            onClick={() =>
              onChange([...value, { owner: unused[0], percent: '0' }])
            }
          >
            + {t('property.addOwner')}
          </button>
        )}
        <span
          role="status"
          className={ok ? 'text-[var(--surface-muted-color)]' : 'text-red-400'}
        >
          {t('property.splitTotal', { total: Number(total.toFixed(2)) })}
        </span>
      </div>
    </fieldset>
  );
}

type FieldProps = {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  required?: boolean;
  min?: string;
  max?: string;
  step?: string;
};

function Field({
  id,
  label,
  value,
  onChange,
  type = 'text',
  required,
  min,
  max,
  step,
}: FieldProps) {
  return (
    <div>
      <label htmlFor={id} className={LABEL}>
        {label}
      </label>
      <input
        id={id}
        type={type}
        required={required}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={FIELD_CLASS}
      />
    </div>
  );
}

type FormProps = {
  record: (PropertyRecord & { id: string }) | null;
  owners: string[];
  onSaved: () => void;
  onCancel: () => void;
};

function PropertyForm({ record, owners, onSaved, onCancel }: FormProps) {
  const { t } = useTranslation();
  const { demoReadOnly, reason } = useDemoReadOnly();
  const uid = useId();
  const [draft, setDraft] = useState<Draft>(() =>
    toDraft(record, owners[0] ?? '')
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const patch = (changes: Partial<Draft>) =>
    setDraft((d) => ({ ...d, ...changes }));
  const patchMortgage = (index: number, changes: Partial<MortgageDraft>) =>
    patch({
      mortgages: draft.mortgages.map((m, i) =>
        i === index ? { ...m, ...changes } : m
      ),
    });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const splits = [draft.owners, ...draft.mortgages.map((m) => m.liable)];
    if (splits.some((s) => Math.abs(sum(s) - 100) > SPLIT_TOLERANCE)) {
      setError(t('property.splitMustBe100'));
      return;
    }
    setBusy(true);
    try {
      const payload = toRecord(draft);
      if (record) await updateProperty(record.id, payload);
      else await createProperty(payload);
      onSaved();
    } catch (err) {
      setError(
        t('property.failed', {
          error: err instanceof Error ? err.message : String(err),
        })
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      aria-label={
        record
          ? t('property.editTitle', { name: record.name })
          : t('property.addTitle')
      }
      className="mt-3 space-y-4 rounded-lg border border-[var(--surface-card-border)] bg-black/20 p-4"
    >
      {error && (
        <div role="alert" className="text-sm text-red-500">
          {error}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          id={`${uid}-name`}
          label={t('property.name')}
          value={draft.name}
          required
          onChange={(v) => patch({ name: v })}
        />
        <Field
          id={`${uid}-value`}
          label={t('property.value')}
          type="number"
          min="0"
          step="any"
          required
          value={draft.value}
          onChange={(v) => patch({ value: v })}
        />
        <Field
          id={`${uid}-vdate`}
          label={t('property.valueDate')}
          type="date"
          required
          value={draft.valueDate}
          onChange={(v) => patch({ valueDate: v })}
        />
        <Field
          id={`${uid}-pprice`}
          label={t('property.purchasePrice')}
          type="number"
          min="0"
          step="any"
          value={draft.purchasePrice}
          onChange={(v) => patch({ purchasePrice: v })}
        />
        <Field
          id={`${uid}-pdate`}
          label={t('property.purchaseDate')}
          type="date"
          value={draft.purchaseDate}
          onChange={(v) => patch({ purchaseDate: v })}
        />
      </div>
      <SplitEditor
        legend={t('property.ownership')}
        idPrefix={`${uid}-own`}
        owners={owners}
        value={draft.owners}
        onChange={(next) => patch({ owners: next })}
      />
      {draft.mortgages.map((m, index) => {
        const id = `${uid}-m${index}`;
        return (
          <fieldset
            key={index}
            className="space-y-3 rounded border border-[var(--surface-card-border)] p-3"
          >
            <legend className="px-1 text-sm font-semibold">
              {t('property.mortgage')} {index + 1}
            </legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                id={`${id}-lender`}
                label={t('property.lender')}
                required
                value={m.lender}
                onChange={(v) => patchMortgage(index, { lender: v })}
              />
              <Field
                id={`${id}-bal`}
                label={t('property.balance')}
                type="number"
                min="0"
                step="any"
                required
                value={m.balance}
                onChange={(v) => patchMortgage(index, { balance: v })}
              />
              <Field
                id={`${id}-bdate`}
                label={t('property.balanceDate')}
                type="date"
                required
                value={m.balanceDate}
                onChange={(v) => patchMortgage(index, { balanceDate: v })}
              />
              <Field
                id={`${id}-rate`}
                label={t('property.rate')}
                type="number"
                min="0"
                max="100"
                step="any"
                required
                value={m.rate}
                onChange={(v) => patchMortgage(index, { rate: v })}
              />
              <div>
                <label htmlFor={`${id}-rtype`} className={LABEL}>
                  {t('property.rateType')}
                </label>
                <select
                  id={`${id}-rtype`}
                  value={m.rateType}
                  onChange={(e) =>
                    patchMortgage(index, {
                      rateType: e.target.value as 'fixed' | 'variable',
                    })
                  }
                  className={FIELD_CLASS}
                >
                  <option value="fixed">{t('property.fixed')}</option>
                  <option value="variable">{t('property.variable')}</option>
                </select>
              </div>
              {m.rateType === 'fixed' && (
                <Field
                  id={`${id}-fixed`}
                  label={t('property.fixedUntil')}
                  type="date"
                  value={m.fixedUntil}
                  onChange={(v) => patchMortgage(index, { fixedUntil: v })}
                />
              )}
              <div>
                <label htmlFor={`${id}-basis`} className={LABEL}>
                  {t('property.termBasis')}
                </label>
                <select
                  id={`${id}-basis`}
                  value={m.termBasis}
                  onChange={(e) =>
                    patchMortgage(index, {
                      termBasis: e.target.value as 'date' | 'months',
                    })
                  }
                  className={FIELD_CLASS}
                >
                  <option value="months">
                    {t('property.remainingMonths')}
                  </option>
                  <option value="date">{t('property.termEndDate')}</option>
                </select>
              </div>
              {m.termBasis === 'date' ? (
                <Field
                  id={`${id}-end`}
                  label={t('property.termEndDate')}
                  type="date"
                  required
                  value={m.termEnd}
                  onChange={(v) => patchMortgage(index, { termEnd: v })}
                />
              ) : (
                <Field
                  id={`${id}-months`}
                  label={t('property.remainingMonths')}
                  type="number"
                  min="0"
                  max="600"
                  step="1"
                  required
                  value={m.months}
                  onChange={(v) => patchMortgage(index, { months: v })}
                />
              )}
              <div>
                <label htmlFor={`${id}-rep`} className={LABEL}>
                  {t('property.repaymentType')}
                </label>
                <select
                  id={`${id}-rep`}
                  value={m.repaymentType}
                  onChange={(e) =>
                    patchMortgage(index, {
                      repaymentType: e.target.value as
                        'repayment' | 'interest_only',
                    })
                  }
                  className={FIELD_CLASS}
                >
                  <option value="repayment">{t('property.repayment')}</option>
                  <option value="interest_only">
                    {t('property.interestOnly')}
                  </option>
                </select>
              </div>
              <Field
                id={`${id}-pay`}
                label={t('property.payment')}
                type="number"
                min="0"
                step="any"
                required
                value={m.payment}
                onChange={(v) => patchMortgage(index, { payment: v })}
              />
              <Field
                id={`${id}-over`}
                label={t('property.overpayment')}
                type="number"
                min="0"
                step="any"
                value={m.overpayment}
                onChange={(v) => patchMortgage(index, { overpayment: v })}
              />
            </div>
            <SplitEditor
              legend={t('property.liability')}
              idPrefix={`${id}-liab`}
              owners={owners}
              value={m.liable}
              onChange={(next) => patchMortgage(index, { liable: next })}
            />
            <button
              type="button"
              className="underline text-sm"
              onClick={() =>
                patch({
                  mortgages: draft.mortgages.filter((_, i) => i !== index),
                })
              }
            >
              {t('property.removeMortgage')}
            </button>
          </fieldset>
        );
      })}
      <button
        type="button"
        className={BUTTON}
        onClick={() =>
          patch({
            mortgages: [...draft.mortgages, blankMortgage(draft.owners)],
          })
        }
      >
        + {t('property.addMortgage')}
      </button>
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={busy || demoReadOnly}
          title={reason()}
          className={BUTTON}
        >
          {busy ? t('accountManagement.saving') : t('accountManagement.save')}
        </button>
        <button type="button" onClick={onCancel} className={BUTTON}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

const shareText = (list: PropertyShare[]) =>
  list.map((s) => `${s.owner} ${s.percent}%`).join(', ');

type PointFormProps = {
  label: string;
  amountLabel: string;
  initialAmount: number;
  onSave: (date: string, amount: number) => Promise<unknown>;
  onSaved: () => void;
  onCancel: () => void;
};

/** Record one dated figure (a new value or balance) without touching the rest. */
function PointForm({
  label,
  amountLabel,
  initialAmount,
  onSave,
  onSaved,
  onCancel,
}: PointFormProps) {
  const { t } = useTranslation();
  const uid = useId();
  const [date, setDate] = useState(todayIso);
  const [amount, setAmount] = useState(String(initialAmount));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await onSave(date, num(amount));
      onSaved();
    } catch (err) {
      setError(
        t('property.failed', {
          error: err instanceof Error ? err.message : String(err),
        })
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      aria-label={label}
      className="flex flex-wrap items-end gap-2 pl-4"
    >
      <Field
        id={`${uid}-amount`}
        label={amountLabel}
        type="number"
        min="0"
        step="any"
        required
        value={amount}
        onChange={setAmount}
      />
      <Field
        id={`${uid}-date`}
        label={t('property.asOfDate')}
        type="date"
        required
        value={date}
        onChange={setDate}
      />
      <button type="submit" disabled={busy} className={BUTTON}>
        {busy ? t('accountManagement.saving') : t('accountManagement.save')}
      </button>
      <button type="button" onClick={onCancel} className={BUTTON}>
        {t('common.cancel')}
      </button>
      {error && (
        <div role="alert" className="w-full text-red-400">
          {error}
        </div>
      )}
    </form>
  );
}

function HistoryList({
  heading,
  entries,
}: {
  heading: string;
  entries: { date: string; amount: number }[];
}) {
  if (entries.length < 2) return null;
  return (
    <details className="pl-4">
      <summary className="cursor-pointer">{heading}</summary>
      <ul className="mt-1 space-y-0.5">
        {[...entries].reverse().map((e) => (
          <li key={e.date}>
            {e.date}: {money(e.amount)}
          </li>
        ))}
      </ul>
    </details>
  );
}

function PropertyRow({
  record,
  onEdit,
  onRemove,
  onChanged,
  disabled,
}: {
  record: PropertyRecord & { id: string };
  onEdit: () => void;
  onRemove: () => void;
  onChanged: () => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  // Which quick update is open: the value, or one mortgage's balance.
  const [updating, setUpdating] = useState<'value' | number | null>(null);
  const done = () => {
    setUpdating(null);
    onChanged();
  };
  const valuations = (record.valuations ?? []).map((v) => ({
    date: v.date,
    amount: v.value_gbp,
  }));
  const owed = record.mortgages.reduce((total, m) => total + m.balance_gbp, 0);
  return (
    <li className="space-y-1 text-sm text-[var(--surface-muted-color)]">
      <div className="flex flex-wrap items-center gap-3">
        <strong className="text-[var(--surface-card-color)]">
          {record.name}
        </strong>
        <span>
          {money(record.value_gbp)} ·{' '}
          {t('property.asOf', { date: record.value_date })}
        </span>
        <span>{shareText(record.owners)}</span>
        <StepSparkline
          label={t('property.valueHistory', { name: record.name })}
          points={valuations.map((v) => ({ date: v.date, value: v.amount }))}
          className="text-[var(--surface-muted-color)]"
        />
        <span className="ml-auto flex gap-3">
          <button
            type="button"
            className="underline"
            disabled={disabled}
            onClick={() => setUpdating('value')}
            aria-label={`${t('property.updateValue')} ${record.name}`}
          >
            {t('property.updateValue')}
          </button>
          <button
            type="button"
            className="underline"
            disabled={disabled}
            onClick={onEdit}
            aria-label={`${t('property.edit')} ${record.name}`}
          >
            {t('property.edit')}
          </button>
          <button
            type="button"
            className="underline"
            disabled={disabled}
            onClick={onRemove}
            aria-label={`${t('property.remove')} ${record.name}`}
          >
            {t('property.remove')}
          </button>
        </span>
      </div>
      {updating === 'value' && (
        <PointForm
          label={t('property.updateValue')}
          amountLabel={t('property.value')}
          initialAmount={record.value_gbp}
          onSave={(date, amount) =>
            recordPropertyValuation(record.id, date, amount)
          }
          onSaved={done}
          onCancel={() => setUpdating(null)}
        />
      )}
      <HistoryList
        heading={t('property.valueHistoryList')}
        entries={valuations}
      />
      {record.mortgages.map((m, index) => (
        <div key={m.id ?? index} className="pl-4">
          {t('property.mortgageLine', {
            lender: m.lender,
            balance: money(m.balance_gbp),
            date: m.balance_date,
            rate: m.interest_rate_pct,
            type: t(
              m.rate_type === 'fixed' ? 'property.fixed' : 'property.variable'
            ),
            liable: shareText(m.liable),
          })}
          {m.id && (
            <button
              type="button"
              className="ml-3 underline"
              disabled={disabled}
              onClick={() => setUpdating(index)}
              aria-label={`${t('property.updateBalance')} ${m.lender}`}
            >
              {t('property.updateBalance')}
            </button>
          )}
          {updating === index && m.id && (
            <PointForm
              label={t('property.updateBalance')}
              amountLabel={t('property.balance')}
              initialAmount={m.balance_gbp}
              onSave={(date, amount) =>
                recordMortgageBalance(record.id, m.id as string, date, amount)
              }
              onSaved={done}
              onCancel={() => setUpdating(null)}
            />
          )}
          <HistoryList
            heading={t('property.balanceHistoryList', { lender: m.lender })}
            entries={(m.balances ?? []).map((b) => ({
              date: b.date,
              amount: b.balance_gbp,
            }))}
          />
        </div>
      ))}
      {record.mortgages.length > 0 && (
        <div className="pl-4">
          {t('property.equity', { equity: money(record.value_gbp - owed) })}
        </div>
      )}
    </li>
  );
}

/**
 * Houses and mortgages the household owns (#11786). Information the household
 * records for itself: none of it is an investment account, so none of it feeds
 * holdings, performance, compliance or pension figures.
 */
export function PropertyCard() {
  const { t } = useTranslation();
  const { demoReadOnly, reason } = useDemoReadOnly();
  const [list, setList] = useState<PropertyList | null>(null);
  const [owners, setOwners] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<
    (PropertyRecord & { id: string }) | 'new' | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const panelId = useId();

  const load = useCallback(() => {
    getProperty().then(
      (result) => {
        setList(result);
        setFailed(false);
      },
      () => setFailed(true)
    );
  }, []);

  useEffect(() => {
    load();
    getOwners().then(
      (found) => setOwners(found.map((o) => o.owner)),
      () => setOwners([])
    );
  }, [load]);

  const properties = list?.properties ?? [];
  const readOnly = demoReadOnly || list?.writable === false;

  function saved() {
    setEditing(null);
    setError(null);
    load();
  }

  async function remove(record: PropertyRecord & { id: string }) {
    if (!window.confirm(t('property.removeConfirm', { name: record.name })))
      return;
    try {
      await deleteProperty(record.id);
      saved();
    } catch (err) {
      setError(
        t('property.failed', {
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  }

  return (
    <section className="mb-6 rounded-lg border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold text-[var(--surface-card-color)]">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-controls={panelId}
            title={open ? t('property.hide') : t('property.show')}
            className="flex items-center gap-2 text-left"
          >
            <span
              aria-hidden="true"
              className={`inline-block text-sm transition-transform ${open ? 'rotate-90' : ''}`}
            >
              ▶
            </span>
            <span>{t('property.title')}</span>
            <span className="text-sm font-normal text-[var(--surface-muted-color)]">
              ({properties.length})
            </span>
          </button>
        </h2>
        <button
          type="button"
          onClick={() => {
            setOpen(true);
            setEditing('new');
          }}
          disabled={editing === 'new' || readOnly || owners.length === 0}
          title={reason()}
          className={`ml-auto ${BUTTON}`}
        >
          + {t('property.add')}
        </button>
      </div>
      {(error || failed) && (
        <div role="alert" className="mt-3 text-sm text-red-400">
          {error ?? t('property.loadFailed')}
        </div>
      )}
      <div id={panelId} hidden={!open} className="mt-1">
        <p className="mb-3 text-sm text-[var(--surface-muted-color)]">
          {t('property.subtitle')}
        </p>
        {list?.writable === false && (
          <p className="mb-3 text-sm text-amber-400">
            {t('property.readOnly')}
          </p>
        )}
        {properties.length === 0 ? (
          <p className="text-sm text-[var(--surface-muted-color)]">
            {t('property.empty')}
          </p>
        ) : (
          <ul className="space-y-3">
            {properties.map((record) => (
              <PropertyRow
                key={record.id}
                record={record}
                disabled={readOnly}
                onChanged={load}
                onEdit={() => setEditing(record)}
                onRemove={() => void remove(record)}
              />
            ))}
          </ul>
        )}
        {editing && (
          <PropertyForm
            key={editing === 'new' ? 'new' : editing.id}
            record={editing === 'new' ? null : editing}
            owners={owners}
            onSaved={saved}
            onCancel={() => setEditing(null)}
          />
        )}
      </div>
    </section>
  );
}

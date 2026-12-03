import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { PensionExpenseItem, PensionForecastSettings } from '../api';
import { MAX_EXPENSE_ITEMS } from '../utils/expenses';

const INPUT_CLASS =
  'w-full rounded-md border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] px-3 py-2 text-sm text-[var(--surface-card-color)] shadow-sm focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]';
const FREQUENCIES = ['monthly', 'yearly'] as const;

type Frequency = PensionExpenseItem['frequency'];

type Props = {
  owner: string;
  name: string;
  settings: PensionForecastSettings;
  update: (patch: PensionForecastSettings) => void;
  /** True until the saved list has arrived, so it cannot be replaced unseen. */
  loading: boolean;
};

function FrequencySelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: Frequency;
  onChange: (value: Frequency) => void;
}) {
  const { t } = useTranslation();
  return (
    <select
      aria-label={label}
      className={INPUT_CLASS}
      value={value}
      onChange={(event) => onChange(event.target.value as Frequency)}
    >
      {FREQUENCIES.map((frequency) => (
        <option key={frequency} value={frequency}>
          {t(`pensionForecast.budget.${frequency}`)}
        </option>
      ))}
    </select>
  );
}

function ItemRow({
  name,
  item,
  onChange,
  onRemove,
}: {
  name: string;
  item: PensionExpenseItem;
  onChange: (item: PensionExpenseItem) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  // Kept as text so a half-typed cost is not saved or overwritten.
  const [amount, setAmount] = useState(String(item.amount));
  const values = { name, item: item.label };

  return (
    <div className="grid items-center gap-2 sm:grid-cols-[2fr_1fr_1fr_auto]">
      <span className="text-sm text-[var(--surface-card-color)]">
        {item.label}
      </span>
      <input
        type="number"
        min={0}
        aria-label={t('pensionForecast.budget.rowCost', values)}
        className={INPUT_CLASS}
        value={amount}
        onChange={(event) => {
          const text = event.target.value;
          setAmount(text);
          if (text !== '' && Number(text) >= 0)
            onChange({ ...item, amount: Number(text) });
        }}
      />
      <FrequencySelect
        label={t('pensionForecast.budget.rowFrequency', values)}
        value={item.frequency}
        onChange={(frequency) => onChange({ ...item, frequency })}
      />
      <button
        type="button"
        className="text-xs underline"
        aria-label={t('pensionForecast.budget.removeLabel', values)}
        onClick={onRemove}
      >
        {t('pensionForecast.cash.remove')}
      </button>
    </div>
  );
}

function NewItem({
  name,
  disabled,
  onAdd,
}: {
  name: string;
  disabled: boolean;
  onAdd: (item: PensionExpenseItem) => void;
}) {
  const { t } = useTranslation();
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [frequency, setFrequency] = useState<Frequency>('monthly');
  const valid = label.trim() !== '' && Number(amount) > 0 && !disabled;

  const add = () => {
    if (!valid) return;
    onAdd({ label: label.trim(), amount: Number(amount), frequency });
    setLabel('');
    setAmount('');
    setFrequency('monthly');
  };
  // Enter adds the line instead of running the surrounding forecast form.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    add();
  };

  return (
    <div className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr_auto]">
      <input
        type="text"
        maxLength={100}
        aria-label={t('pensionForecast.budget.itemName', { name })}
        placeholder={t('pensionForecast.budget.placeholder')}
        className={INPUT_CLASS}
        value={label}
        onChange={(event) => setLabel(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <input
        type="number"
        min={0}
        aria-label={t('pensionForecast.budget.itemCost', { name })}
        placeholder="£"
        className={INPUT_CLASS}
        value={amount}
        onChange={(event) => setAmount(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <FrequencySelect
        label={t('pensionForecast.budget.itemFrequency', { name })}
        value={frequency}
        onChange={setFrequency}
      />
      <button
        type="button"
        onClick={add}
        disabled={!valid}
        className="rounded-full border border-[var(--surface-card-border)] px-4 py-2 text-sm font-medium text-[var(--surface-card-color)] disabled:opacity-50"
        aria-label={t('pensionForecast.budget.addLabel', { name })}
      >
        {t('pensionForecast.cash.add')}
      </button>
    </div>
  );
}

/** One person's current spending as line items, each monthly or yearly. */
export default function ExpenseItems(props: Props) {
  const { name, settings, update, loading } = props;
  const { t } = useTranslation();
  const items = settings.expense_items ?? [];
  const save = (next: PensionExpenseItem[]) =>
    update({ expense_items: next.length ? next : undefined });

  return (
    <div className="space-y-2">
      <p className="block text-sm font-medium text-[var(--surface-muted-color)]">
        {t('pensionForecast.budget.heading', { name })}
      </p>
      {items.map((item, index) => (
        <ItemRow
          // Remounted when a line is removed, so no row keeps another's text.
          key={`${index}-${items.length}`}
          name={name}
          item={item}
          onChange={(next) =>
            save(items.map((old, i) => (i === index ? next : old)))
          }
          onRemove={() => save(items.filter((_, i) => i !== index))}
        />
      ))}
      <NewItem
        name={name}
        disabled={loading || items.length >= MAX_EXPENSE_ITEMS}
        onAdd={(item) => save([...items, item])}
      />
      <p className="text-xs text-[var(--surface-muted-color)]">
        {t('pensionForecast.budget.helper')}
      </p>
    </div>
  );
}

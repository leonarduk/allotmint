import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { PensionExpenseItem } from '../api';
import { MAX_EXPENSE_ITEMS, type Budget } from '../utils/expenses';

const INPUT_CLASS =
  'w-full rounded-md border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] px-3 py-2 text-sm text-[var(--surface-card-color)] shadow-sm focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]';
const FREQUENCIES = ['monthly', 'yearly'] as const;

//: The years the forecast settings accept for a line's start and end years.
const MIN_YEAR = 1900;
const MAX_YEAR = 2200;

type Frequency = PensionExpenseItem['frequency'];

type Props = {
  settings: Budget;
  update: (patch: Budget) => void;
  /** True until the saved list has arrived, so it cannot be replaced unseen. */
  loading: boolean;
};

function FrequencySelect({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: Frequency;
  disabled?: boolean;
  onChange: (value: Frequency) => void;
}) {
  const { t } = useTranslation();
  return (
    <select
      aria-label={label}
      className={INPUT_CLASS}
      value={value}
      disabled={disabled}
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
  item,
  disabled,
  onChange,
  onRemove,
}: {
  item: PensionExpenseItem;
  disabled: boolean;
  onChange: (item: PensionExpenseItem) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  // Kept as text so a half-typed cost is not saved or overwritten.
  const [amount, setAmount] = useState(String(item.amount));
  const [startYear, setStartYear] = useState(
    item.start_year == null ? '' : String(item.start_year)
  );
  const [endYear, setEndYear] = useState(
    item.end_year == null ? '' : String(item.end_year)
  );
  const values = { item: item.label };

  // A partial year stays in the box but is not saved until it is a real year.
  const changeYear = (
    text: string,
    setText: (value: string) => void,
    save: (year: number | null) => void
  ) => {
    setText(text);
    if (text === '') {
      save(null);
      return;
    }
    const year = Number(text);
    if (Number.isInteger(year) && year >= MIN_YEAR && year <= MAX_YEAR) {
      save(year);
    }
  };

  return (
    <div className="grid items-center gap-2 sm:grid-cols-[2fr_1fr_1fr_1fr_1fr_auto]">
      <span className="text-sm text-[var(--surface-card-color)]">
        {item.label}
      </span>
      <input
        type="number"
        min={0}
        aria-label={t('pensionForecast.budget.rowCost', values)}
        className={INPUT_CLASS}
        value={amount}
        disabled={disabled}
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
        disabled={disabled}
        onChange={(frequency) => onChange({ ...item, frequency })}
      />
      {/* Optional: a cost that only begins later, such as a child's school fees. */}
      <input
        type="number"
        min={MIN_YEAR}
        max={MAX_YEAR}
        aria-label={t('pensionForecast.budget.rowStartYear', values)}
        placeholder={t('pensionForecast.budget.startYearPlaceholder')}
        className={INPUT_CLASS}
        value={startYear}
        disabled={disabled}
        onChange={(event) =>
          changeYear(event.target.value, setStartYear, (start_year) =>
            onChange({ ...item, start_year })
          )
        }
      />
      {/* Optional: a mortgage or a time-limited cost stops in the year given. */}
      <input
        type="number"
        min={MIN_YEAR}
        max={MAX_YEAR}
        aria-label={t('pensionForecast.budget.rowEndYear', values)}
        placeholder={t('pensionForecast.budget.endYearPlaceholder')}
        className={INPUT_CLASS}
        value={endYear}
        disabled={disabled}
        onChange={(event) =>
          changeYear(event.target.value, setEndYear, (end_year) =>
            onChange({ ...item, end_year })
          )
        }
      />
      <button
        type="button"
        className="text-xs underline"
        aria-label={t('pensionForecast.budget.removeLabel', values)}
        disabled={disabled}
        onClick={onRemove}
      >
        {t('pensionForecast.cash.remove')}
      </button>
    </div>
  );
}

function NewItem({
  disabled,
  onAdd,
}: {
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
        aria-label={t('pensionForecast.budget.itemName')}
        placeholder={t('pensionForecast.budget.placeholder')}
        className={INPUT_CLASS}
        value={label}
        onChange={(event) => setLabel(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <input
        type="number"
        min={0}
        aria-label={t('pensionForecast.budget.itemCost')}
        placeholder="£"
        className={INPUT_CLASS}
        value={amount}
        onChange={(event) => setAmount(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <FrequencySelect
        label={t('pensionForecast.budget.itemFrequency')}
        value={frequency}
        onChange={setFrequency}
      />
      <button
        type="button"
        onClick={add}
        disabled={!valid}
        className="rounded-full border border-[var(--surface-card-border)] px-4 py-2 text-sm font-medium text-[var(--surface-card-color)] disabled:opacity-50"
        aria-label={t('pensionForecast.budget.addLabel')}
      >
        {t('pensionForecast.cash.add')}
      </button>
    </div>
  );
}

/** Current spending as line items, each monthly or yearly. */
export default function ExpenseItems(props: Props) {
  const { settings, update, loading } = props;
  const { t } = useTranslation();
  const items = settings.expense_items ?? [];
  const save = (next: PensionExpenseItem[]) =>
    update({ expense_items: next.length ? next : undefined });

  return (
    <div className="space-y-2">
      <p className="block text-sm font-medium text-[var(--surface-muted-color)]">
        {t('pensionForecast.budget.lines')}
      </p>
      {items.map((item, index) => (
        <ItemRow
          // Remounted when a line is removed, or once settings arrive and may
          // swap whose budget shows, so no row keeps another's text.
          key={`${index}-${items.length}-${loading}`}
          item={item}
          // An edit now would replace a partner's budget before it was read.
          disabled={loading}
          onChange={(next) =>
            save(items.map((old, i) => (i === index ? next : old)))
          }
          onRemove={() => save(items.filter((_, i) => i !== index))}
        />
      ))}
      <NewItem
        disabled={loading || items.length >= MAX_EXPENSE_ITEMS}
        onAdd={(item) => save([...items, item])}
      />
    </div>
  );
}

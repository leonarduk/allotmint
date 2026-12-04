import { useRef, useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  downloadBudgetCsv,
  parseBudgetCsv,
  type BudgetCsvError,
} from '../lib/budgetCsv';
import type { Budget } from '../utils/expenses';

const BUTTON_CLASS =
  'rounded-full border border-[var(--surface-card-border)] px-4 py-2 text-sm font-medium text-[var(--surface-card-color)] disabled:opacity-50';

type Props = {
  budget: Budget;
  /** Names the downloaded file after the household it belongs to. */
  name: string;
  update: (patch: Budget) => void;
  /** True until the saved budget has arrived, so an import cannot erase it unseen. */
  disabled: boolean;
};

/** Move a budget between this page and a CSV file. */
export default function BudgetCsvTransfer({
  budget,
  name,
  update,
  disabled,
}: Props) {
  const { t } = useTranslation();
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{
    kind: 'error' | 'success';
    text: string;
  } | null>(null);

  const describeError = (error: BudgetCsvError): string => {
    switch (error.kind) {
      case 'empty':
        return t('pensionForecast.budget.csv.empty');
      case 'tooMany':
        return t('pensionForecast.budget.csv.tooMany', { max: error.max });
      case 'name':
        return t('pensionForecast.budget.csv.rowName', { row: error.row });
      case 'amount':
        return t('pensionForecast.budget.csv.rowAmount', {
          row: error.row,
          amount: error.value,
        });
      case 'frequency':
        return t('pensionForecast.budget.csv.rowFrequency', {
          row: error.row,
          frequency: error.value,
        });
      case 'year':
        return t('pensionForecast.budget.csv.rowYear', {
          row: error.row,
          year: error.value,
        });
      case 'order':
        return t('pensionForecast.budget.csv.rowOrder', { row: error.row });
    }
  };

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = parseBudgetCsv(await file.text());
      if (!result.ok) {
        setMessage({ kind: 'error', text: describeError(result.error) });
        return;
      }
      update(result.budget);
      setMessage({
        kind: 'success',
        text: t('pensionForecast.budget.csv.imported'),
      });
    } catch (ex) {
      setMessage({
        kind: 'error',
        text: ex instanceof Error ? ex.message : String(ex),
      });
    } finally {
      setBusy(false);
      // Let the same file be chosen again after it has been corrected.
      input.value = '';
    }
  };

  return (
    <div className="space-y-2">
      <p className="text-xs text-[var(--surface-muted-color)]">
        {t('pensionForecast.budget.csv.helper')}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={BUTTON_CLASS}
          disabled={disabled}
          onClick={() => downloadBudgetCsv(budget, name)}
        >
          {t('pensionForecast.budget.csv.export')}
        </button>
        <button
          type="button"
          className={BUTTON_CLASS}
          disabled={disabled || busy}
          onClick={() => fileInput.current?.click()}
        >
          {t('pensionForecast.budget.csv.import')}
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          aria-label={t('pensionForecast.budget.csv.import')}
          onChange={handleFile}
        />
      </div>
      {message && (
        <p
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={
            message.kind === 'error'
              ? 'text-xs text-red-600'
              : 'text-xs text-[var(--surface-muted-color)]'
          }
        >
          {message.text}
        </p>
      )}
    </div>
  );
}

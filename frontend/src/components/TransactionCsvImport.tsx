import { useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';

import {
  importTransactionsCsv,
  type TransactionCsvImportResponse,
  type TransactionCsvRow,
} from '../api';
import { useDemoReadOnly } from '../hooks/useDemoReadOnly';

const BUTTON =
  'rounded border border-gray-700 px-3 py-1 text-sm text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50';
const MAX_SHOWN = 500;
const STATUS_KEY = {
  new: 'statusNew',
  duplicate: 'statusDuplicate',
  error: 'statusError',
} as const;
const STATUS_CLASS = {
  new: 'text-green-400',
  duplicate: 'text-gray-400',
  error: 'text-red-400',
} as const;

function describe(row: TransactionCsvRow): string {
  const parts: string[] = [];
  if (row.ticker)
    parts.push(row.units != null ? `${row.units} × ${row.ticker}` : row.ticker);
  if (row.price_gbp != null) parts.push(`@ ${row.price_gbp}`);
  if (row.amount_minor != null)
    parts.push(`£${(row.amount_minor / 100).toFixed(2)}`);
  return parts.join(' ');
}

/** What the file would do, row by row; rejected rows first so they are not missed. */
function PreviewTable({ rows }: { rows: TransactionCsvRow[] }) {
  const { t } = useTranslation();
  const ordered = [...rows].sort(
    (a, b) => Number(b.status === 'error') - Number(a.status === 'error')
  );
  const headings = ['line', 'status', 'detail', 'note'] as const;
  return (
    <div className="max-h-80 overflow-auto">
      <table className="w-full text-left text-sm text-gray-200">
        <thead className="text-gray-400">
          <tr>
            {headings.map((heading) => (
              <th key={heading} scope="col" className="py-1 pr-2">
                {t(`accountManagement.csv.${heading}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ordered.slice(0, MAX_SHOWN).map((row) => (
            <tr key={row.line} className="align-top">
              <td className="py-1 pr-2">{row.line}</td>
              <td className={`py-1 pr-2 ${STATUS_CLASS[row.status]}`}>
                {t(`accountManagement.csv.${STATUS_KEY[row.status]}`)}
              </td>
              <td className="py-1 pr-2">
                {[row.date, row.type, describe(row)].filter(Boolean).join(' ')}
              </td>
              <td className="py-1">{row.message ?? row.warning}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {ordered.length > MAX_SHOWN && (
        <p className="text-sm text-gray-400">
          {t('accountManagement.csv.more', {
            count: ordered.length - MAX_SHOWN,
          })}
        </p>
      )}
    </div>
  );
}

/** Preview the chosen file, then import it on confirmation. */
function useCsvImport(owner: string, account: string, onImported: () => void) {
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<TransactionCsvImportResponse | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(chosen: File, dryRun: boolean) {
    setBusy(true);
    setError(null);
    try {
      const response = await importTransactionsCsv(
        owner,
        account,
        chosen,
        dryRun
      );
      setResult(response);
      if (!dryRun) {
        setFile(null);
        onImported();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function choose(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const chosen = input.files?.[0];
    if (!chosen) return;
    setFile(chosen);
    setResult(null);
    void send(chosen, true);
    // Let the same file be chosen again after it has been corrected.
    input.value = '';
  }

  return {
    result,
    error,
    busy,
    choose,
    confirm: () => file && void send(file, false),
  };
}

type Props = {
  owner: string;
  account: string;
  /** Called after rows were written. */
  onImported: () => void;
  onClose: () => void;
};

/** Import a transactions CSV into one account: nothing is written until confirmed (#11641). */
export function TransactionCsvImport({
  owner,
  account,
  onImported,
  onClose,
}: Props) {
  const { t } = useTranslation();
  const { demoReadOnly, reason: disabledReason } = useDemoReadOnly();
  const { result, error, busy, choose, confirm } = useCsvImport(
    owner,
    account,
    onImported
  );
  const newRows = result?.counts.new ?? 0;

  return (
    <div className="space-y-3 rounded-lg border border-[var(--surface-card-border)] bg-black/20 p-4">
      <p className="text-sm text-gray-400">{t('accountManagement.csv.help')}</p>
      <label className="block text-sm text-gray-300">
        <span className="mb-1 block">{t('accountManagement.csv.file')}</span>
        <input
          type="file"
          accept=".csv,text/csv"
          disabled={busy || demoReadOnly}
          onChange={choose}
        />
      </label>
      {busy && (
        <p role="status" className="text-sm text-gray-400">
          {t('accountManagement.csv.checking')}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-500">
          {t('accountManagement.csv.failed', { error })}
        </p>
      )}
      {result && (
        <>
          <p role="status" className="text-sm text-gray-200">
            {result.dry_run
              ? t('accountManagement.csv.summary', result.counts)
              : t('accountManagement.csv.done', { count: newRows })}
          </p>
          {result.dry_run && newRows === 0 && (
            <p className="text-sm text-gray-400">
              {t('accountManagement.csv.nothing')}
            </p>
          )}
          <PreviewTable rows={result.rows} />
        </>
      )}
      <div className="flex gap-2">
        {result?.dry_run && newRows > 0 && (
          <button
            type="button"
            onClick={confirm}
            disabled={busy || demoReadOnly}
            title={disabledReason()}
            className={BUTTON}
          >
            {t('accountManagement.csv.confirm', { count: newRows })}
          </button>
        )}
        <button type="button" onClick={onClose} className={BUTTON}>
          {result && !result.dry_run
            ? t('accountManagement.csv.close')
            : t('common.cancel')}
        </button>
      </div>
    </div>
  );
}

import { useTranslation } from 'react-i18next';
import { buildCsv, type CsvCell } from '../lib/tableCsv';
import { downloadCsvText } from '../utils/downloadCsvText';

interface Props {
  /** Download name, without the date or extension. */
  filename: string;
  headers: string[];
  /** The rows as the table shows them: same filters, same order, same text. */
  rows: CsvCell[][];
  /** Names the table for screen readers, e.g. "Dividends by period". */
  label?: string;
}

/**
 * "Export CSV (what is shown)" for a table (#12203). Export only reads, so it
 * stays enabled in the read-only demo, as decided in #11658.
 */
export default function ExportCsvButton({
  filename,
  headers,
  rows,
  label,
}: Props) {
  const { t } = useTranslation();
  const date = new Date().toISOString().slice(0, 10);
  return (
    <button
      type="button"
      className="rounded btn-outline px-3 py-1"
      aria-label={label ? `${t('app.exportCsv')}: ${label}` : undefined}
      disabled={rows.length === 0}
      onClick={() =>
        downloadCsvText(buildCsv(headers, rows), `${filename}-${date}.csv`)
      }
    >
      {t('app.exportCsv')}
    </button>
  );
}

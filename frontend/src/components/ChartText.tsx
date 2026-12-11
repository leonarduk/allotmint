// The text that goes with a chart: its one-sentence summary and a way to read
// the same figures as a table (#12128).
import type { MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';

export type ChartTable = {
  columns: string[];
  /** The first cell of each row is its heading and must be unique. */
  rows: Array<Array<string | number>>;
};

type Props = {
  /** The chart points its `aria-describedby` here. */
  id: string;
  summary: string;
} & (
  | { tableHref: string; table?: never }
  | { table: ChartTable; tableHref?: never }
);

/** Sent to the linked table, so one that hides figures can show them. */
export const SHOW_TABLE_EVENT = 'chart-show-table';

/**
 * Moves to the table without following the link: the page's `<base href="/">`
 * turns a bare `#id` into a visit to the home page.
 */
function showTable(event: MouseEvent, href: string) {
  event.preventDefault();
  const table = document.getElementById(href.slice(1));
  table?.dispatchEvent(new CustomEvent(SHOW_TABLE_EVENT));
  table?.scrollIntoView?.({ block: 'start' });
  table?.focus({ preventScroll: true });
}

export default function ChartText({ id, summary, tableHref, table }: Props) {
  const { t } = useTranslation();
  const linkStyle = 'cursor-pointer underline';
  return (
    <div className="space-y-1 text-xs text-[var(--surface-muted-color)]">
      <p id={id}>{summary}</p>
      {tableHref !== undefined ? (
        <a
          href={tableHref}
          onClick={(event) => showTable(event, tableHref)}
          className={linkStyle}
        >
          {t('charts.viewAsTable')}
        </a>
      ) : (
        <details>
          <summary className={linkStyle}>{t('charts.viewAsTable')}</summary>
          <div className="mt-1 max-h-64 overflow-auto">
            <table className="min-w-full text-[var(--surface-card-color)]">
              <thead>
                <tr>
                  {table.columns.map((column) => (
                    <th key={column} className="px-2 py-1 text-right">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map(([heading, ...cells]) => (
                  <tr key={heading}>
                    <th
                      scope="row"
                      className="px-2 py-1 text-right font-normal"
                    >
                      {heading}
                    </th>
                    {cells.map((cell, i) => (
                      <td key={i} className="px-2 py-1 text-right">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}

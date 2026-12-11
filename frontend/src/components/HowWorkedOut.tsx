import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

/**
 * "How this is worked out" (#12098): the one panel for the working behind a
 * headline figure, and the pieces each figure's explanation is laid out with.
 *
 * `children` is called only while the panel is open, so a closed panel costs
 * nothing. It must show the inputs the figure was computed from, passed in by
 * the code that computed it, not work them out again. Information only.
 */
export default function HowWorkedOut({
  figure,
  testId,
  children,
}: {
  /** The figure's name, read out after the button's own text. */
  figure: string;
  testId: string;
  children: () => ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className="text-sm">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((current) => !current)}
        // Text button: the global button background is unreadable on tinted cards.
        className="border-0 bg-transparent p-0 text-left font-semibold underline"
      >
        {t('howWorkedOut.button')}
        <span className="sr-only">: {figure}</span>
      </button>
      {open && (
        <div
          id={panelId}
          data-testid={testId}
          className="mt-2 space-y-3 border-l-2 border-current/30 pl-3 font-normal"
        >
          {children()}
        </div>
      )}
    </div>
  );
}

export function WorkingSteps({ steps }: { steps: string[] }) {
  const { t } = useTranslation();
  return (
    <div>
      <p className="font-semibold">{t('howWorkedOut.stepsHeading')}</p>
      <ol className="list-decimal space-y-1 pl-5">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
    </div>
  );
}

export type WorkingRow = { key: string; cells: ReactNode[] };

const cellClass = (index: number, textColumns: number) =>
  `border-b border-current/20 py-1 pr-3 align-top ${index < textColumns ? 'text-left' : 'text-right'}`;

/** A table of inputs: leading text columns, then figures. */
export function WorkingTable({
  caption,
  columns,
  rows,
  footer,
  textColumns = 1,
}: {
  caption: string;
  columns: string[];
  rows: WorkingRow[];
  /** The figure the rows come to, under the table. */
  footer?: ReactNode[];
  /** How many leading columns hold words, so they are left-aligned. */
  textColumns?: number;
}) {
  return (
    <div className="max-h-96 overflow-auto">
      <table className="w-full border-collapse">
        <caption className="text-left font-semibold">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th key={column} scope="col" className={cellClass(index, textColumns)}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              {row.cells.map((cell, index) => (
                <td key={columns[index]} className={cellClass(index, textColumns)}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {footer && (
          <tfoot>
            <tr className="font-semibold">
              {footer.map((cell, index) => (
                <td key={columns[index]} className={cellClass(index, textColumns)}>
                  {cell}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

/** Single-value inputs, as name and value pairs. */
export function WorkingFacts({
  heading,
  facts,
}: {
  heading: string;
  facts: [label: string, value: ReactNode][];
}) {
  return (
    <div>
      <p className="font-semibold">{heading}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3">
        {facts.map(([label, value]) => (
          <div key={label} className="contents">
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** Where each input is changed, and the rules year for any tax figure. */
export function WorkingSources({
  links,
  rulesYear,
}: {
  links: { to: string; label: string }[];
  rulesYear?: string;
}) {
  const { t } = useTranslation();
  return (
    <div>
      {rulesYear && <p>{t('howWorkedOut.rulesYear', { year: rulesYear })}</p>}
      <p className="font-semibold">{t('howWorkedOut.editHeading')}</p>
      <ul className="list-disc pl-5">
        {links.map((link) => (
          <li key={link.to}>
            <Link to={link.to} className="underline" style={{ color: 'inherit' }}>
              {link.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

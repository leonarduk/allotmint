import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import {
  isShortfall,
  settledAmount,
  type CashflowEntry,
  type CashflowPerson,
  type CashflowRow,
} from '../utils/pensionCashflow';
import { downloadYearCsv, priceBasisLabel } from '../lib/pensionCashflowCsv';
import { SHOW_TABLE_EVENT } from './ChartText';
import { estateEstimate } from '../utils/inheritanceTax';

type FormatMoney = (value: number) => string;

type Column = {
  key: string;
  label: string;
  cell: (row: CashflowRow) => ReactNode;
  /** Shown before "show all columns". */
  compact?: boolean;
  /** False: left out of "show all columns", as the full set repeats it. */
  full?: boolean;
  tone?: (row: CashflowRow) => string;
};

/** Years shown or expanded together on a narrow screen. */
type Band = { shown: CashflowRow; hidden: CashflowRow[] };

/** The charts' "view as table" links point here. */
export const TABLE_ID = 'pension-cashflow-table';
const NARROW_QUERY = '(max-width: 767px)';
const MAX_BANDS = 10;
const BAND_YEARS = 5;
const CELL = 'whitespace-nowrap px-1.5 py-2 text-right md:px-2';
const HEAD =
  'sticky top-0 bg-[var(--surface-card-bg)] px-1.5 py-2 align-bottom md:px-2';
const YEAR = 'sticky left-0 z-10 px-1.5 py-2 text-left font-normal md:px-2';

// Optional calls: not every environment this renders in has matchMedia.
function useNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(
    () => window.matchMedia?.(NARROW_QUERY).matches === true
  );
  useEffect(() => {
    const query = window.matchMedia?.(NARROW_QUERY);
    const update = () => setNarrow(query?.matches === true);
    query?.addEventListener('change', update);
    return () => query?.removeEventListener('change', update);
  }, []);
  return narrow;
}

/**
 * At most ten bands of at least five years, each shown by its last year, so
 * the balance on show is what the band ends with.
 */
function bandsOf(rows: CashflowRow[]): Band[] {
  const size =
    rows.length <= MAX_BANDS
      ? 1
      : Math.max(BAND_YEARS, Math.ceil(rows.length / MAX_BANDS));
  const bands: Band[] = [];
  for (let start = 0; start < rows.length; start += size) {
    const years = rows.slice(start, start + size);
    bands.push({ shown: years[years.length - 1], hidden: years.slice(0, -1) });
  }
  return bands;
}

function columnsFor(
  rows: CashflowRow[],
  people: CashflowPerson[],
  t: TFunction,
  formatMoney: FormatMoney
): Column[] {
  const optional = (value: number | null) =>
    value === null ? '—' : formatMoney(value);
  const amount = (value: number) => (value >= 0.5 ? formatMoney(value) : '—');
  // Hidden until a pot is drawn, so a plan with no pension shows no empty columns.
  const showWithdrawals = rows.some(
    (row) => row.taxFreeDrawn + row.taxableDrawn > 0
  );
  const showAnnuity = rows.some((row) => row.annuityIncome);
  const showOther = rows.some((row) => row.otherIncome);
  // Whose pots the pots chart stacks, so the table holds its figures too.
  const potOwners = people.filter((person) =>
    rows.some((row) => potLeft(row, person.owner) >= 0.5)
  );
  const label = (key: string) => t(`pensionForecast.cash.${key}`);
  // Estimates only, from published allowances (#12097).
  const estates = new Map(
    rows.map((row) => [row.year, estateEstimate(row, people.length)])
  );
  return [
    {
      key: 'income',
      label: label('income'),
      compact: true,
      full: false,
      cell: (row) => formatMoney(row.total),
    },
    ...people.map((person, i) => ({
      key: person.owner,
      label: person.name,
      cell: (row: CashflowRow) => (
        <PersonDetail entry={row.people[i]} formatMoney={formatMoney} />
      ),
    })),
    {
      key: 'lumpSum',
      label: label('lumpColumn'),
      cell: (row) => (row.lumpSum ? formatMoney(row.lumpSum) : '—'),
    },
    ...(showWithdrawals
      ? [
          {
            key: 'taxFree',
            label: label('pensionTaxFree'),
            cell: (row: CashflowRow) => amount(row.taxFreeDrawn),
          },
          {
            key: 'taxable',
            label: label('pensionTaxable'),
            cell: (row: CashflowRow) => amount(row.taxableDrawn),
          },
        ]
      : []),
    ...(showOther
      ? [
          {
            key: 'other',
            label: t('pensionForecast.otherIncome.column'),
            cell: (row: CashflowRow) => amount(row.otherIncome ?? 0),
          },
        ]
      : []),
    ...(showAnnuity
      ? [
          {
            key: 'annuity',
            label: t('pensionForecast.annuity.income'),
            cell: (row: CashflowRow) => amount(row.annuityIncome ?? 0),
          },
        ]
      : []),
    {
      key: 'savingsUsed',
      label: label('savingsUsed'),
      cell: (row) => amount(row.savingsUsed),
    },
    {
      key: 'spending',
      label: label('spending'),
      compact: true,
      cell: (row) => optional(row.spending),
    },
    {
      key: 'net',
      label: label('net'),
      cell: (row) => optional(settledAmount(row.net)),
    },
    {
      key: 'balance',
      label: label('balance'),
      compact: true,
      cell: (row) => optional(settledAmount(row.balance)),
      tone: (row) =>
        `font-semibold ${isShortfall(row.balance) ? 'text-red-600' : ''}`,
    },
    // The household total is what the verdict judges; with one person the full
    // view already has it as that person's column.
    ...(potOwners.length > 0
      ? [
          {
            key: 'pensionPot',
            label: label('pensionPotLeft'),
            compact: true,
            full: potOwners.length > 1,
            cell: (row: CashflowRow) => formatMoney(row.pensionPot),
          },
        ]
      : []),
    ...potOwners.map((person) => ({
      key: `pot_${person.owner}`,
      label: t('pensionForecast.wealth.pensionFor', { name: person.name }),
      cell: (row: CashflowRow) => amount(potLeft(row, person.owner)),
    })),
    {
      key: 'estate',
      label: t('pensionForecast.estate.column'),
      cell: (row) => optional(estates.get(row.year)?.estate ?? null),
    },
    {
      key: 'inheritanceTax',
      label: t('pensionForecast.estate.taxColumn'),
      cell: (row) => optional(estates.get(row.year)?.tax ?? null),
    },
  ];
}

function potLeft(row: CashflowRow, owner: string) {
  return row.pensionPots.find((pot) => pot.owner === owner)?.balance ?? 0;
}

/**
 * A chart's "view as table" link asks for every figure, so it opens all
 * columns and years.
 */
function useShowEverything(show: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(show);
  useEffect(() => {
    latest.current = show;
  });
  useEffect(() => {
    const element = ref.current;
    const listener = () => latest.current();
    element?.addEventListener(SHOW_TABLE_EVENT, listener);
    return () => element?.removeEventListener(SHOW_TABLE_EVENT, listener);
  }, []);
  return ref;
}

export default function CashflowTable({
  rows,
  people,
  formatMoney,
}: {
  rows: CashflowRow[];
  people: CashflowPerson[];
  formatMoney: FormatMoney;
}) {
  const { t } = useTranslation();
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const narrow = useNarrowScreen();
  const columns = columnsFor(rows, people, t, formatMoney).filter((column) =>
    showAll ? column.full !== false : column.compact
  );
  const bands = narrow
    ? bandsOf(rows)
    : rows.map((row) => ({ shown: row, hidden: [] }));
  const toggle = (year: number) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(year)) next.add(year);
      return next;
    });
  const rowProps = { people, columns, showAges: !showAll };
  const ref = useShowEverything(() => {
    setShowAll(true);
    setOpen(new Set(bandsOf(rows).map((band) => band.shown.year)));
  });
  return (
    <div
      id={TABLE_ID}
      ref={ref}
      tabIndex={-1}
      className="scroll-mt-4 rounded-2xl bg-[var(--surface-card-bg)] p-2 shadow-sm md:p-3"
    >
      <button
        type="button"
        aria-expanded={showAll}
        onClick={() => setShowAll(!showAll)}
        className="mb-2 rounded-full border border-[var(--surface-card-border)] px-3 py-1 text-xs font-medium text-[var(--surface-card-color)]"
      >
        {t(
          `pensionForecast.cash.${showAll ? 'showFewerColumns' : 'showAllColumns'}`
        )}
      </button>
      <div className="max-h-96 overflow-auto" data-testid="cashflow-scroll">
        <table className="min-w-full text-xs text-[var(--surface-card-color)] md:text-sm">
          <caption className="mb-2 text-left text-lg font-semibold">
            {t(
              `pensionForecast.combine.cashflowHeading${people.length === 1 ? 'Solo' : ''}`
            )}
          </caption>
          <TableHead columns={columns} />
          <tbody>
            {bands.map(({ shown, hidden }) => (
              <BandRows
                key={shown.year}
                shown={shown}
                hidden={hidden}
                open={open.has(shown.year)}
                onToggle={() => toggle(shown.year)}
                {...rowProps}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function TableHead({ columns }: { columns: Column[] }) {
  const { t } = useTranslation();
  return (
    <thead>
      <tr>
        <th className={`${HEAD} left-0 z-30 text-left`}>
          {t('pensionForecast.combine.year')}
        </th>
        {columns.map((column) => (
          <th key={column.key} className={`${HEAD} z-20 text-right`}>
            {column.label}
          </th>
        ))}
        <th className={`${HEAD} z-20 text-right`}>
          {t('pensionForecast.cash.downloadYearCsv')}
        </th>
      </tr>
    </thead>
  );
}

type RowProps = {
  people: CashflowPerson[];
  columns: Column[];
  /** The full columns give ages per person, so the year cell need not. */
  showAges: boolean;
};

function BandRows({
  shown,
  hidden,
  open,
  onToggle,
  ...rowProps
}: Band & RowProps & { open: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  if (hidden.length === 0) return <YearRow row={shown} {...rowProps} />;
  const range = { from: hidden[0].year, to: hidden[hidden.length - 1].year };
  const short = hidden.find((row) => isShortfall(row.balance));
  return (
    <>
      {open &&
        hidden.map((row) => <YearRow key={row.year} row={row} {...rowProps} />)}
      <YearRow row={shown} {...rowProps}>
        <button
          type="button"
          aria-expanded={open}
          aria-label={t(
            `pensionForecast.cash.${open ? 'hideYears' : 'showYears'}`,
            range
          )}
          onClick={onToggle}
          className="mt-1 block whitespace-nowrap rounded-full border border-[var(--surface-card-border)] px-2 py-1 text-xs"
        >
          {open ? '−' : '+'}
          {hidden.length}
        </button>
        {short && !open && (
          <span className="block whitespace-nowrap text-xs text-red-600">
            {t('pensionForecast.cash.shortIn', { year: short.year })}
          </span>
        )}
      </YearRow>
    </>
  );
}

function YearRow({
  row,
  people,
  columns,
  showAges,
  children,
}: RowProps & { row: CashflowRow; children?: ReactNode }) {
  const { t } = useTranslation();
  const shade = row.year % 2 === 0;
  // A sticky cell needs its own background or the other columns show through.
  const background = shade
    ? 'bg-[var(--surface-muted-bg)]'
    : 'bg-[var(--surface-card-bg)]';
  return (
    <tr className={background}>
      <th scope="row" className={`${YEAR} ${background}`}>
        {row.year}
        {showAges &&
          row.people.map((entry, i) =>
            entry.status === 'ended' ? null : (
              <span
                key={people[i].owner}
                className="block whitespace-nowrap text-xs text-[var(--surface-muted-color)]"
              >
                {people.length === 1
                  ? t('pensionForecast.cash.ageOnly', { age: entry.age })
                  : t('pensionForecast.cash.personAtAge', {
                      name: people[i].name,
                      age: entry.age,
                    })}
              </span>
            )
          )}
        {children}
      </th>
      {columns.map((column) => (
        <td key={column.key} className={`${CELL} ${column.tone?.(row) ?? ''}`}>
          {column.cell(row)}
        </td>
      ))}
      <td className={CELL}>
        <button
          type="button"
          onClick={() => downloadYearCsv(row, priceBasisLabel(people))}
          aria-label={t('pensionForecast.cash.downloadYearCsvLabel', {
            year: row.year,
          })}
          className="rounded-full border border-[var(--surface-card-border)] px-2 py-1 text-xs font-medium text-[var(--surface-card-color)]"
        >
          {t('pensionForecast.cash.downloadYearCsv')}
        </button>
      </td>
    </tr>
  );
}

function PersonDetail({
  entry,
  formatMoney,
}: {
  entry: CashflowEntry;
  formatMoney: FormatMoney;
}) {
  const { t } = useTranslation();
  const note = 'block text-xs text-[var(--surface-muted-color)]';
  const survivor = (entry.survivorDb ?? 0) + (entry.survivorAnnuity ?? 0);
  return (
    <>
      {entry.status === 'ended' ? '—' : formatMoney(entry.income)}
      <span className={note}>
        {t(`pensionForecast.combine.status.${entry.status}`, {
          age: entry.age,
        })}
      </span>
      {entry.tax >= 0.5 && (
        <span className={note}>
          {t('pensionForecast.combine.afterTax', {
            tax: formatMoney(entry.tax),
          })}
        </span>
      )}
      {survivor >= 0.5 && (
        <span className={note}>
          {t('pensionForecast.combine.survivorPensionCell', {
            amount: formatMoney(survivor),
          })}
        </span>
      )}
      {entry.potEmpty && (
        <span className={note}>
          {t('pensionForecast.combine.potEmptyCell')}
        </span>
      )}
    </>
  );
}

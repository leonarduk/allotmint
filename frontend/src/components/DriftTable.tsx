import { useCallback, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Link } from 'react-router-dom';
import type {
  RebalanceClassRow,
  RebalanceClassTotal,
  RebalancePlan,
  RebalancePosition,
  RebalancePositionAccount,
} from '../types';
import { assetClassLabel } from '../lib/assetClass';
import tableStyles from '../styles/table.module.css';
import { AccountLink } from './AccountLink';

const pct = new Intl.NumberFormat('en-GB', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const gbp = new Intl.NumberFormat('en-GB', {
  style: 'currency',
  currency: 'GBP',
});
const COLUMN_COUNT = 6;

type Status = { text: string; className: string };

function driftStatus(row: RebalanceClassRow, t: TFunction): Status {
  if (row.parent != null && row.parent === row.asset_class)
    return {
      text: t('strategy.drift.needsSubClass'),
      className: 'text-amber-600 dark:text-amber-400',
    };
  if (row.in_band == null || row.drift_pct == null)
    return { text: '—', className: '' };
  if (row.in_band)
    return {
      text: t('strategy.drift.inBand'),
      className: 'text-green-600 dark:text-green-400',
    };
  return row.drift_pct > 0
    ? {
        text: t('strategy.drift.overweight'),
        className: 'text-red-600 dark:text-red-400',
      }
    : {
        text: t('strategy.drift.underweight'),
        className: 'text-amber-600 dark:text-amber-400',
      };
}

/**
 * Rows the table marks Overweight or Underweight: same checks, same order, as
 * driftStatus. Class-total rows are deliberately not counted: the backend puts
 * no tolerance band on them and the table marks them only "Class total" (see
 * totalsBeyondTolerance for how the summary mentions them, #11937).
 */
const isOutsideBand = (row: RebalanceClassRow) =>
  !(row.parent != null && row.parent === row.asset_class) &&
  row.in_band === false &&
  row.drift_pct != null;

/**
 * Class-total rows the table shows (only those with sub-class rows) whose gap
 * is larger than the tolerance. Sub-class gaps in the same direction add up, so
 * this can happen with every row inside its band.
 */
function totalsBeyondTolerance(plan: RebalancePlan): RebalanceClassTotal[] {
  const parents = new Set(plan.classes.map((row) => row.parent));
  return (plan.class_totals ?? []).filter(
    (total) =>
      parents.has(total.asset_class) &&
      Math.abs(total.drift_pct ?? 0) > plan.policy.tolerance_pct
  );
}

const gapList = (rows: { label: string; drift_pct: number | null }[]) =>
  rows.map((row) => `${row.label} ${formatDrift(row.drift_pct)} pp`).join(', ');

const SUMMARY_GAPS = 3;

/** Neutral count of rows outside tolerance, and the largest gaps by absolute drift. */
function DriftSummary({ plan }: { plan: RebalancePlan }) {
  const { t } = useTranslation();
  const tolerance = pct.format(plan.policy.tolerance_pct);
  const outside = plan.classes.filter(isOutsideBand);
  if (outside.length === 0) {
    const totals = totalsBeyondTolerance(plan);
    return (
      <p className="mb-2 text-sm" data-testid="drift-summary">
        {totals.length === 0
          ? t('strategy.drift.summaryNone', { tolerance })
          : t('strategy.drift.summaryNoneTotals', {
              tolerance,
              totals: gapList(totals),
            })}
      </p>
    );
  }
  const gaps = gapList(
    [...outside]
      .sort((a, b) => Math.abs(b.drift_pct ?? 0) - Math.abs(a.drift_pct ?? 0))
      .slice(0, SUMMARY_GAPS)
  );
  return (
    <p className="mb-2 text-sm" data-testid="drift-summary">
      {t('strategy.drift.summaryOutside', {
        count: outside.length,
        tolerance,
        gaps,
      })}
    </p>
  );
}

/** A sub-class row (not a split class's own "no sub-class" row). */
const isSubRow = (row: RebalanceClassRow) =>
  row.parent != null && row.parent !== row.asset_class;

/** The classify page, scoped to ``owner`` (#9495). */
const classifyPath = (owner: string) =>
  `/strategy/classify${owner ? `?owner=${encodeURIComponent(owner)}` : ''}`;

const formatPct = (value: number | null) =>
  value == null ? '—' : `${pct.format(value)}%`;

const formatDrift = (value: number | null) =>
  value == null ? '—' : `${value > 0 ? '+' : ''}${pct.format(value)}`;

/** One drift row's figures, shared by bucket rows and class-total rows. */
type Figures = {
  current_value: number;
  current_pct: number;
  target_pct: number | null;
  drift_pct: number | null;
};

function FigureCells({ row, status }: { row: Figures; status: Status }) {
  return (
    <>
      <td className="px-2 py-1 text-right">{gbp.format(row.current_value)}</td>
      <td className="px-2 py-1 text-right">{formatPct(row.current_pct)}</td>
      <td className="px-2 py-1 text-right">{formatPct(row.target_pct)}</td>
      <td className="px-2 py-1 text-right">{formatDrift(row.drift_pct)}</td>
      <td className={`px-2 py-1 ${status.className}`}>{status.text}</td>
    </>
  );
}

/** Label cell; a button toggling the position list when the row has any. */
function LabelCell({
  label,
  positions,
  expanded,
  controls,
  onToggle,
  indent,
}: {
  label: string;
  positions: RebalancePosition[];
  expanded: boolean;
  controls: string;
  onToggle: () => void;
  indent?: boolean;
}) {
  const { t } = useTranslation();
  const pad = indent ? 'py-1 pl-6 pr-2' : 'px-2 py-1';
  if (positions.length === 0) return <td className={pad}>{label}</td>;
  return (
    <td className={pad}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={controls}
        aria-label={t('strategy.drift.togglePositions', { label })}
        className={`${tableStyles.groupToggle} text-left`}
      >
        <span aria-hidden="true" className={tableStyles.groupToggleIcon}>
          {expanded ? '−' : '+'}
        </span>
        <span>{label}</span>
        <span className={tableStyles.groupCount}>({positions.length})</span>
      </button>
    </td>
  );
}

/** A GBP value, or "No price" for a holding with no GBP price. */
function Amount({ value }: { value: number | null }) {
  const { t } = useTranslation();
  if (value == null)
    return (
      <span className="text-amber-600 dark:text-amber-400">
        {t('strategy.drift.noPrice')}
      </span>
    );
  return <>{gbp.format(value)}</>;
}

/** How long a position has been held, or "-" with a tooltip saying why it is unknown (#11862). */
export function DaysHeld({
  days,
  since,
}: {
  days: number | null | undefined;
  since: string | null | undefined;
}) {
  const { t } = useTranslation();
  if (days == null || !since) {
    const why = t('strategy.drift.daysHeldUnknown');
    return (
      <span title={why} aria-label={why} className="cursor-help">
        -
      </span>
    );
  }
  const text = t('strategy.drift.daysHeld', { count: days });
  const years = Math.floor(days / 365);
  const months = Math.floor((days % 365) / 30);
  const label =
    days >= 30
      ? t('strategy.drift.daysHeldHint', { days: text, years, months })
      : text;
  return (
    <span
      title={t('strategy.drift.daysHeldTooltip', { days: text, since })}
      className="cursor-help"
    >
      {label}
    </span>
  );
}

/** Each account's part of a holding held in several accounts (#11480). */
function AccountBreakdown({
  owner,
  ticker,
  accounts,
}: {
  owner: string;
  ticker: string;
  accounts: RebalancePositionAccount[];
}) {
  const { t } = useTranslation();
  return (
    <ul
      aria-label={t('strategy.drift.byAccount', { ticker })}
      className="flex basis-full flex-wrap gap-x-3 pl-3 text-xs tabular-nums"
    >
      {accounts.map((a) => (
        <li key={a.account_id} className="whitespace-nowrap">
          <span className="text-[var(--surface-muted-color)]">
            <AccountLink owner={owner} account={a.account_id}>
              {a.account}
            </AccountLink>
          </span>{' '}
          <Amount value={a.value_gbp} />
          {' · '}
          <DaysHeld days={a.days_held} since={a.held_since} />
        </li>
      ))}
    </ul>
  );
}

function PositionItem({
  owner,
  position,
}: {
  owner: string;
  position: RebalancePosition;
}) {
  const { t } = useTranslation();
  const accounts = position.accounts ?? [];
  const multi = accounts.length > 1;
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 py-0.5">
      <span className="min-w-0 break-words">
        <Link
          to={`/research/${encodeURIComponent(position.ticker)}`}
          className="underline"
        >
          {position.ticker}
        </Link>
        {position.name && (
          <span className="text-[var(--surface-muted-color)]">
            {' '}
            {position.name}
          </span>
        )}
      </span>
      <span className="whitespace-nowrap tabular-nums">
        <span className="text-[var(--surface-muted-color)]">
          {multi ? (
            t('strategy.drift.combinedTotal')
          ) : (
            <AccountLink owner={owner} account={position.account_id}>
              {position.account}
            </AccountLink>
          )}
        </span>
        {' · '}
        <Amount value={position.value_gbp} />
        {position.value_gbp != null && <> · {formatPct(position.pct)}</>}
        {' · '}
        <span className="text-[var(--surface-muted-color)]">
          {t('strategy.drift.daysHeldLabel')}
        </span>{' '}
        <DaysHeld days={position.days_held} since={position.held_since} />
      </span>
      {multi && (
        <AccountBreakdown
          owner={owner}
          ticker={position.ticker}
          accounts={accounts}
        />
      )}
    </li>
  );
}

/** The expanded row: every position in the bucket, as the backend sorted them. */
function PositionsRow({
  owner,
  id,
  label,
  positions,
}: {
  owner: string;
  id: string;
  label: string;
  positions: RebalancePosition[];
}) {
  const { t } = useTranslation();
  return (
    <tr id={id}>
      <td
        colSpan={COLUMN_COUNT}
        className="bg-[var(--surface-muted-bg)] px-2 pb-2 pl-6 text-sm"
      >
        {/* Pinned to the visible width so a table that scrolls sideways on a
            phone still shows each position's value without scrolling. The 5rem
            allows for the page gutters and this cell's left indent. */}
        <ul
          aria-label={t('strategy.drift.positionsIn', { label })}
          className="sticky left-0 max-w-[calc(100vw-5rem)]"
        >
          {positions.map((p) => (
            <PositionItem
              key={`${p.account_id ?? '*'}:${p.ticker}`}
              owner={owner}
              position={p}
            />
          ))}
        </ul>
      </td>
    </tr>
  );
}

type RowSpec = {
  key: string;
  label: string;
  text: string;
  positions: RebalancePosition[];
  figures: Figures;
  status: Status;
  indent?: boolean;
  strong?: boolean;
};

function ExpandableRow({
  owner,
  spec,
  idPrefix,
  expanded,
  onToggle,
}: {
  owner: string;
  spec: RowSpec;
  idPrefix: string;
  expanded: boolean;
  onToggle: (key: string) => void;
}) {
  const controls = `${idPrefix}-${spec.key}`;
  return (
    <>
      <tr className={spec.strong ? 'font-semibold' : undefined}>
        <LabelCell
          label={spec.text}
          positions={spec.positions}
          expanded={expanded}
          controls={controls}
          onToggle={() => onToggle(spec.key)}
          indent={spec.indent}
        />
        <FigureCells row={spec.figures} status={spec.status} />
      </tr>
      {expanded && spec.positions.length > 0 && (
        <PositionsRow
          owner={owner}
          id={controls}
          label={spec.label}
          positions={spec.positions}
        />
      )}
    </>
  );
}

function totalSpec(total: RebalanceClassTotal, t: TFunction): RowSpec {
  return {
    key: `total:${total.asset_class}`,
    label: total.label,
    text: total.label,
    positions: total.holdings ?? [],
    figures: total,
    status: { text: t('strategy.drift.classTotal'), className: '' },
    strong: true,
  };
}

function bucketSpec(row: RebalanceClassRow, t: TFunction): RowSpec {
  return {
    key: row.asset_class,
    label: row.label,
    text: row.label,
    positions: row.holdings ?? [],
    figures: row,
    status: driftStatus(row, t),
  };
}

/**
 * Rows in display order: a split class's total row (#11459) comes before its
 * sub-class rows, which are indented under it. Classes the policy targets as a
 * whole are a single row, as before.
 */
function rowSpecs(plan: RebalancePlan, t: TFunction): RowSpec[] {
  const totals = new Map(
    (plan.class_totals ?? []).map((total) => [total.asset_class, total])
  );
  const emitted = new Set<string>();
  const specs: RowSpec[] = [];
  for (const row of plan.classes) {
    const total = row.parent != null ? totals.get(row.parent) : undefined;
    if (total && !emitted.has(total.asset_class)) {
      emitted.add(total.asset_class);
      specs.push(totalSpec(total, t));
    }
    const spec = bucketSpec(row, t);
    // Indented under its class total; without one (an older backend), keep
    // the "Bond › Long gilts" context in the label.
    if (total) spec.indent = true;
    else if (isSubRow(row) && row.parent)
      spec.text = `${assetClassLabel(row.parent)} › ${row.label}`;
    specs.push(spec);
  }
  return specs;
}

function UnclassifiedRow({
  plan,
  owner,
}: {
  plan: RebalancePlan;
  owner: string;
}) {
  const { t } = useTranslation();
  return (
    <tr>
      <td className="px-2 py-1">{t('strategy.drift.unclassified')}</td>
      <td className="px-2 py-1 text-right">
        {gbp.format(plan.unclassified_value)}
      </td>
      <td className="px-2 py-1 text-right">
        {pct.format(plan.unclassified_pct)}%
      </td>
      <td className="px-2 py-1 text-right">—</td>
      <td className="px-2 py-1 text-right">—</td>
      <td className="px-2 py-1 text-amber-600 dark:text-amber-400">
        <Link
          to={classifyPath(owner)}
          className="underline"
          title={t('strategy.drift.classifyLink')}
        >
          {t('strategy.drift.needsAssetClass')}
        </Link>
      </td>
    </tr>
  );
}

function DriftHead() {
  const { t } = useTranslation();
  return (
    <thead>
      <tr>
        <th className="px-2 py-1 text-left">
          {t('strategy.drift.col.assetClass')}
        </th>
        <th className="px-2 py-1 text-right">
          {t('strategy.drift.col.value')}
        </th>
        <th className="px-2 py-1 text-right">
          {t('strategy.drift.col.current')}
        </th>
        <th className="px-2 py-1 text-right">
          {t('strategy.drift.col.target')}
        </th>
        <th className="px-2 py-1 text-right">
          {t('strategy.drift.col.driftPp')}
        </th>
        <th className="px-2 py-1 text-left">
          {t('strategy.drift.col.status')}
        </th>
      </tr>
    </thead>
  );
}

function useExpanded() {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const toggle = useCallback((key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  return { expanded, toggle };
}

/**
 * Current vs target weight per asset class or sub-class. Each row with
 * positions expands to list them: ticker, account, GBP value and share of
 * the portfolio, largest first. A holding held in several accounts (listed
 * once when the policy groups by ticker, #11480) shows its combined value and
 * share, with each account's value beneath.
 */
export default function DriftTable({
  plan,
  owner,
  title,
}: {
  plan: RebalancePlan;
  owner: string;
  title?: string;
}) {
  const { t } = useTranslation();
  const { expanded, toggle } = useExpanded();
  const heading = title
    ? t('strategy.drift.sleeveTitle', { sleeve: title })
    : t('strategy.drift.title');
  // Unique per table, so sleeve tables on one page never share row ids.
  const idPrefix = `drift-${useId()}`;
  return (
    <section
      className="mb-6"
      aria-label={title ? heading : t('strategy.drift.ariaLabel')}
    >
      <h2 className="mb-2 text-xl">{heading}</h2>
      <DriftSummary plan={plan} />
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <DriftHead />
          <tbody>
            {rowSpecs(plan, t).map((spec) => (
              <ExpandableRow
                key={spec.key}
                owner={owner}
                spec={spec}
                idPrefix={idPrefix}
                expanded={expanded.has(spec.key)}
                onToggle={toggle}
              />
            ))}
            {plan.unclassified_value > 0 && (
              <UnclassifiedRow plan={plan} owner={owner} />
            )}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-xs text-[var(--surface-muted-color)]">
        {t('strategy.drift.totalLine', {
          total: gbp.format(plan.total_value),
          tolerance: pct.format(plan.policy.tolerance_pct),
        })}
      </p>
      {(plan.excluded_negative_value ?? 0) < 0 && (
        <p
          className="mt-1 text-xs text-[var(--surface-muted-color)]"
          data-testid="drift-excluded-negative"
        >
          {t('strategy.drift.excludedNegative', {
            amount: gbp.format(plan.excluded_negative_value ?? 0),
          })}
        </p>
      )}
    </section>
  );
}

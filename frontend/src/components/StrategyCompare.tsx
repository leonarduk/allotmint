import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { getRebalancePlan } from '../api';
import AccountPicker from './AccountPicker';
import { formatStrategyTargets } from '../lib/allocationTargets';
import {
  compareRows,
  type CompareFigures,
  type CompareHolding,
  type CompareInstrument,
  type CompareRow,
} from '../lib/strategyCompare';
import type { RebalancePlan } from '../types';
import { AccountLink } from './AccountLink';
import { joinNodes } from '../utils/accountSentences';

const pct = new Intl.NumberFormat('en-GB', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const gbp = new Intl.NumberFormat('en-GB', {
  style: 'currency',
  currency: 'GBP',
});

const formatPct = (value: number | null) =>
  value == null ? '—' : `${pct.format(value)}%`;
const formatPp = (value: number | null) =>
  value == null ? '—' : `${value > 0 ? '+' : ''}${pct.format(value)}`;

const muted = 'text-[var(--surface-muted-color)]';
const cell = 'px-2 py-1 text-right tabular-nums whitespace-nowrap';
const divider = 'border-l border-[var(--surface-muted-bg)]';

function driftClass({ drift, inBand }: CompareFigures): string {
  if (drift == null || inBand == null) return '';
  if (inBand) return 'text-green-600 dark:text-green-400';
  return drift > 0
    ? 'text-red-600 dark:text-red-400'
    : 'text-amber-600 dark:text-amber-400';
}

function usePlans(
  owner: string,
  other: string,
  accountIds: string[],
  otherAccountIds: string[],
  basePlan: RebalancePlan
) {
  const [plans, setPlans] = useState<[RebalancePlan, RebalancePlan] | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);
  const accountsKey = accountIds.join(',');
  const otherAccountsKey = otherAccountIds.join(',');

  // basePlan changes whenever the page reloads its own plan (new targets,
  // applied strategy), so the comparison follows it.
  useEffect(() => {
    let cancelled = false;
    setError(null);
    Promise.all([
      // No targets_from: the left side takes the same sleeve-aware path as the
      // page's own drift table (basePlan), so the two cannot diverge.
      getRebalancePlan(owner, accountsKey ? accountsKey.split(',') : []),
      getRebalancePlan(
        other,
        otherAccountsKey ? otherAccountsKey.split(',') : [],
        owner
      ),
    ])
      .then((next) => {
        if (!cancelled) setPlans(next);
      })
      .catch((err) => {
        if (cancelled) return;
        setPlans(null);
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [owner, other, accountsKey, otherAccountsKey, basePlan]);

  return { plans, error };
}

function SideCells({ figures }: { figures: CompareFigures }) {
  return (
    <>
      <td className={`${cell} ${divider}`}>{gbp.format(figures.value)}</td>
      <td className={cell}>{formatPct(figures.pct)}</td>
      <td className={`${cell} ${driftClass(figures)}`}>
        {formatPp(figures.drift)}
      </td>
    </>
  );
}

function HoldingCells({ holding }: { holding: CompareHolding | null }) {
  const { t } = useTranslation();
  return (
    <>
      <td className={`${cell} ${divider}`}>
        {!holding
          ? '—'
          : holding.value == null
            ? t('strategy.drift.noPrice')
            : gbp.format(holding.value)}
      </td>
      <td className={cell}>{formatPct(holding?.pct ?? null)}</td>
      <td />
    </>
  );
}

/** Not holding it is 0%; holding it with no price leaves the weight unknown. */
const weightOf = (holding: CompareHolding | null) =>
  holding ? holding.pct : 0;

function weightDifference(
  left: CompareHolding | null,
  right: CompareHolding | null
): number | null {
  const a = weightOf(left);
  const b = weightOf(right);
  return a == null || b == null ? null : a - b;
}

function InstrumentRow({ instrument }: { instrument: CompareInstrument }) {
  const { t } = useTranslation();
  const { ticker, name, left, right } = instrument;
  const shared = Boolean(left && right);
  return (
    <tr className="text-sm">
      <td className="min-w-[18rem] py-1 pl-8 pr-2">
        <Link
          to={`/research/${encodeURIComponent(ticker)}`}
          className="underline"
        >
          {ticker}
        </Link>
        {shared && (
          <span className="ml-2 rounded border px-1 text-xs">
            {t('strategy.compare.shared')}
          </span>
        )}
        {name && <div className={`text-xs ${muted}`}>{name}</div>}
      </td>
      <td />
      <HoldingCells holding={left} />
      <HoldingCells holding={right} />
      <td className={`${cell} ${divider}`}>
        {formatPp(weightDifference(left, right))}
      </td>
    </tr>
  );
}

function ClassRows({
  row,
  sharedOnly,
}: {
  row: CompareRow;
  sharedOnly: boolean;
}) {
  const { t } = useTranslation();
  const instruments = sharedOnly
    ? row.instruments.filter((i) => i.left && i.right)
    : row.instruments;
  return (
    <>
      <tr className="border-t font-semibold">
        <th
          scope="row"
          className={`py-1 pr-2 text-left ${row.indent ? 'pl-5' : 'pl-2'}`}
        >
          {row.key === 'unclassified'
            ? t('strategy.drift.unclassified')
            : row.label}
        </th>
        <td className={cell}>{formatPct(row.target)}</td>
        <SideCells figures={row.left} />
        <SideCells figures={row.right} />
        <td className={`${cell} ${divider}`}>
          {formatPp(row.left.pct - row.right.pct)}
        </td>
      </tr>
      {instruments.map((instrument) => (
        <InstrumentRow key={instrument.ticker} instrument={instrument} />
      ))}
    </>
  );
}

/** "Alex · ISA", from what the plan actually covers. */
function useSideHeading() {
  const { t } = useTranslation();
  return (owner: string, name: string, plan: RebalancePlan) => {
    const every = plan.available_accounts?.length ?? 0;
    const covered =
      plan.accounts.length < every
        ? joinNodes(
            plan.accounts.map((a) => ({
              key: a.id,
              node: (
                <AccountLink owner={owner} account={a.id}>
                  {a.label}
                </AccountLink>
              ),
            })),
            ' + '
          )
        : t('strategy.accounts.all');
    return (
      <>
        {name} · {covered}
      </>
    );
  };
}

function CompareTable({
  plans: [left, right],
  owner,
  other,
  ownerName,
  otherName,
}: {
  plans: [RebalancePlan, RebalancePlan];
  owner: string;
  other: string;
  ownerName: string;
  otherName: string;
}) {
  const { t } = useTranslation();
  const [sharedOnly, setSharedOnly] = useState(false);
  const heading = useSideHeading();
  const rows = useMemo(() => compareRows(left, right), [left, right]);
  const sharedCount = new Set(
    rows.flatMap((r) =>
      r.instruments.filter((i) => i.left && i.right).map((i) => i.ticker)
    )
  ).size;

  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={sharedOnly}
            onChange={(e) => setSharedOnly(e.target.checked)}
          />
          {t('strategy.compare.sharedOnly')}
        </label>
        <span className={muted}>
          {t('strategy.compare.sharedCount', { count: sharedCount })}
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th rowSpan={2} className="px-2 py-1 text-left align-bottom">
                {t('strategy.compare.colInstrument')}
              </th>
              <th rowSpan={2} className={`${cell} align-bottom`}>
                {t('strategy.compare.colTarget')}
              </th>
              {[
                heading(owner, ownerName, left),
                heading(other, otherName, right),
              ].map(
                (name, index) => (
                  <th
                    key={index}
                    colSpan={3}
                    scope="colgroup"
                    className={`px-2 py-1 text-center ${divider}`}
                  >
                    {name}
                  </th>
                )
              )}
              <th rowSpan={2} className={`${cell} align-bottom ${divider}`}>
                {t('strategy.compare.colDiff')}
              </th>
            </tr>
            <tr>
              <SideHeadings />
              <SideHeadings />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <ClassRows key={row.key} row={row} sharedOnly={sharedOnly} />
            ))}
            <tr className="border-t-2 font-semibold">
              <th scope="row" className="px-2 py-1 text-left">
                {t('strategy.compare.total')}
              </th>
              <td />
              {[left, right].map((plan, index) => (
                <TotalCells key={index} value={plan.total_value} />
              ))}
              <td className={divider} />
            </tr>
          </tbody>
        </table>
      </div>
    </>
  );
}

function SideHeadings() {
  const { t } = useTranslation();
  return (
    <>
      <th className={`${cell} ${divider}`}>{t('strategy.drift.col.value')}</th>
      <th className={cell}>{t('strategy.drift.col.current')}</th>
      <th className={cell}>{t('strategy.drift.col.driftPp')}</th>
    </>
  );
}

function TotalCells({ value }: { value: number }) {
  return (
    <>
      <td className={`${cell} ${divider}`}>{gbp.format(value)}</td>
      <td />
      <td />
    </>
  );
}

/**
 * Two owners side by side against the first owner's strategy. Instruments are
 * matched by ticker within each asset class.
 */
export default function StrategyCompare({
  owner,
  other,
  ownerName,
  otherName,
  accountIds,
  basePlan,
  strategyName,
}: {
  owner: string;
  other: string;
  ownerName: string;
  otherName: string;
  /** The first owner's selected accounts; empty means all. */
  accountIds: string[];
  basePlan: RebalancePlan;
  strategyName?: string;
}) {
  const { t } = useTranslation();
  const [otherAccounts, setOtherAccounts] = useState<string[]>([]);
  const { plans, error } = usePlans(
    owner,
    other,
    accountIds,
    otherAccounts,
    basePlan
  );
  const otherAvailable = plans?.[1].available_accounts ?? [];
  const names = { owner: ownerName, other: otherName };
  const title = t('strategy.compare.title', names);
  const targets = basePlan.policy.targets;
  const hasTargets = Object.keys(targets).length > 0;

  return (
    <section className="mb-6" aria-label={title}>
      <h2 className="mb-1 text-xl">{title}</h2>
      {hasTargets && (
        <p className="text-sm">
          {strategyName && <strong>{strategyName} · </strong>}
          {t('strategy.compare.targets', {
            targets: formatStrategyTargets(targets),
          })}
        </p>
      )}
      <p className={`mb-2 text-xs ${muted}`}>
        {hasTargets
          ? t('strategy.compare.help', names)
          : t('strategy.compare.noTargets', names)}
      </p>
      {otherAvailable.length > 1 && (
        <AccountPicker
          label={t('strategy.compare.accountsFor', { name: otherName })}
          accounts={otherAvailable}
          selected={otherAccounts}
          onChange={setOtherAccounts}
        />
      )}
      {error ? (
        <p className="break-words text-sm text-red-600">
          {t('strategy.compare.error', { owner: otherName, error })}
        </p>
      ) : plans ? (
        <CompareTable
          plans={plans}
          owner={owner}
          other={other}
          ownerName={ownerName}
          otherName={otherName}
        />
      ) : (
        <p className={`text-sm ${muted}`}>{t('strategy.compare.loading')}</p>
      )}
    </section>
  );
}

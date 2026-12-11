import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import {
  getNewCashPlan,
  getOwners,
  getRebalancePlan,
  getStrategies,
  saveAllocationPolicy,
} from '../api';
import type {
  AllocationPolicy,
  NewCashPlan,
  OwnerSummary,
  RebalanceAccount,
  RebalancePlan,
  RebalanceSleeveRow,
  RebalanceTrade,
  StrategyList,
} from '../types';
import AccountPicker from '../components/AccountPicker';
import CashDeploymentCard from '../components/CashDeploymentCard';
import DecisionJournal from '../components/DecisionJournal';
import DriftTable from '../components/DriftTable';
import { PriceTimeNote } from '../components/PriceTimestamps';
import EmptyState from '../components/EmptyState';
import PlanBriefCard from '../components/PlanBriefCard';
import SleevesPanel from '../components/SleevesPanel';
import StrategyCompare from '../components/StrategyCompare';
import StrategyLibrary from '../components/StrategyLibrary';
import StrategyStressPanel from '../components/StrategyStressPanel';
import TargetFields from '../components/TargetFields';
import {
  createOwnerDisplayLookup,
  getOwnerDisplayName,
  sanitizeOwners,
  rememberOwner,
} from '../utils/owners';
import { useRoute } from '../RouteContext';
import { useDefaultOwner } from '../hooks/useDefaultOwner';
import { ViewingOwner } from '../components/ViewingOwner';
import {
  currentWeights,
  draftFromCurrent,
  draftFromTargets,
  draftTotalOk,
  targetsFromDraft,
  type TargetDraft,
} from '../lib/allocationTargets';
import { SUB_ASSET_CLASSES, allocationKeyLabel } from '../lib/assetClass';
import { AccountLink } from '../components/AccountLink';

const gbp = new Intl.NumberFormat('en-GB', {
  style: 'currency',
  currency: 'GBP',
});

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

function useOwnerSelection() {
  const route = useRoute();
  const [params, setParams] = useSearchParams();
  const [owners, setOwners] = useState<OwnerSummary[]>([]);
  const [ownersError, setOwnersError] = useState<string | null>(null);
  const [selectedOwner, setSelectedOwner] = useState('');

  useEffect(() => {
    let cancelled = false;
    getOwners()
      .then((list) => {
        if (!cancelled)
          setOwners(sanitizeOwners(Array.isArray(list) ? list : []));
      })
      .catch((error) => {
        if (!cancelled) setOwnersError(errorText(error));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // `?owner=` (shared with the Current tab, #12005) or the route owner wins,
  // else the signed-in user's owner, else owners[0] (#10753).
  const preferred = useDefaultOwner(
    owners,
    params.get('owner')?.trim() || route.selectedOwner
  );
  useEffect(() => {
    if (!preferred) return;
    setSelectedOwner((current) => current || preferred);
  }, [preferred]);

  const selectOwner = (owner: string) => {
    rememberOwner(owners, owner);
    setSelectedOwner(owner);
    route.setSelectedOwner(owner);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('owner', owner);
        next.delete('account'); // an account type picked for the previous owner
        return next;
      },
      { replace: true }
    );
  };
  return { owners, ownersError, selectedOwner, selectOwner };
}

/** An empty `accountIds` means every account. */
function useRebalancePlan(owner: string, accountIds: string[]) {
  const { t } = useTranslation();
  const [plan, setPlan] = useState<RebalancePlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const accountsKey = accountIds.join(',');
  // Only the latest request may update state, so a slow response for an
  // earlier selection cannot overwrite the current one.
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (!owner) return;
    const request = ++latest.current;
    setLoading(true);
    setError(null);
    try {
      const next = await (accountsKey
        ? getRebalancePlan(owner, accountsKey.split(','))
        : getRebalancePlan(owner));
      if (request === latest.current) setPlan(next);
    } catch (err) {
      if (request !== latest.current) return;
      setPlan(null);
      setError(t('strategy.loadPlanError', { owner, error: errorText(err) }));
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [owner, accountsKey, t]);

  useEffect(() => {
    void reload(); // errors are captured into state inside reload
  }, [reload]);

  return { plan, loading, error, reload };
}

function useStrategies(owner: string) {
  const { t } = useTranslation();
  const [data, setData] = useState<StrategyList | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!owner) return;
    setError(null);
    try {
      setData(await getStrategies(owner));
    } catch (err) {
      setData(null);
      setError(
        t('strategy.loadStrategiesError', { owner, error: errorText(err) })
      );
    }
  }, [owner, t]);

  useEffect(() => {
    void reload(); // errors are captured into state inside reload
  }, [reload]);

  return { data, error, reload };
}

/**
 * Cash can count with Short gilts / ultrashort whenever Bond is targeted by
 * sub-class (the sleeve needs no target of its own) and Cash has none of its
 * own (#11463, #11493).
 */
function canCountCashWithShortGilts(targets: Record<string, number>): boolean {
  const bondBySubClass = (SUB_ASSET_CLASSES.bond ?? []).some(
    (sub) => (targets[sub.key] ?? 0) > 0
  );
  return bondBySubClass && !((targets.cash ?? 0) > 0);
}

function PolicyToggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

/** Commodity producers' shares count as Commodity unless the policy says otherwise (#11468). */
function producersAsCommodity(policy: AllocationPolicy): boolean {
  return policy.commodity_equities_as_commodity !== false;
}

/** A holding in several accounts is listed once unless the policy says otherwise (#11480). */
function positionsByTicker(policy: AllocationPolicy): boolean {
  return policy.group_positions_by_ticker !== false;
}

function TargetEditor({
  owner,
  plan,
  onSaved,
}: {
  owner: string;
  plan: RebalancePlan;
  onSaved: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<TargetDraft>(() =>
    draftFromTargets(plan.policy.targets)
  );
  const [tolerance, setTolerance] = useState(String(plan.policy.tolerance_pct));
  const [cashWithShort, setCashWithShort] = useState(
    Boolean(plan.policy.cash_with_short_gilts)
  );
  const [producersCommodity, setProducersCommodity] = useState(() =>
    producersAsCommodity(plan.policy)
  );
  const [groupByTicker, setGroupByTicker] = useState(() =>
    positionsByTicker(plan.policy)
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useMemo(() => currentWeights(plan), [plan]);

  useEffect(() => {
    setDraft(draftFromTargets(plan.policy.targets));
    setTolerance(String(plan.policy.tolerance_pct));
    setCashWithShort(Boolean(plan.policy.cash_with_short_gilts));
    setProducersCommodity(producersAsCommodity(plan.policy));
    setGroupByTicker(positionsByTicker(plan.policy));
  }, [plan.policy]);

  const totalOk = draftTotalOk(draft);
  const canCombineCash = canCountCashWithShortGilts(targetsFromDraft(draft));

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      // Sent when on, or to turn it off; when omitted the backend keeps the
      // saved flag only while the new targets still allow it.
      const sendFlag =
        canCombineCash &&
        (cashWithShort || Boolean(plan.policy.cash_with_short_gilts));
      await saveAllocationPolicy(owner, {
        targets: targetsFromDraft(draft),
        tolerance_pct: parseFloat(tolerance),
        ...(sendFlag ? { cash_with_short_gilts: cashWithShort } : {}),
        // Sent when unticked, or when a saved false is being ticked back on;
        // ticked over a default policy sends nothing, so the default needs no key.
        ...(!producersCommodity || !producersAsCommodity(plan.policy)
          ? { commodity_equities_as_commodity: producersCommodity }
          : {}),
        // Same rule for grouping positions by ticker (#11480).
        ...(!groupByTicker || !positionsByTicker(plan.policy)
          ? { group_positions_by_ticker: groupByTicker }
          : {}),
      });
      await onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={handleSave}
      className="mb-6"
      aria-label={t('strategy.targets.title')}
    >
      <h2 className="mb-2 text-xl">{t('strategy.targets.title')}</h2>
      <p className="mb-2 text-xs text-[var(--surface-muted-color)]">
        {t('strategy.targets.help')}
      </p>
      <TargetFields draft={draft} onChange={setDraft} current={current} />
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <label className="text-sm" htmlFor="rebalance-tolerance">
          {t('strategy.targets.tolerance')}
        </label>
        <input
          id="rebalance-tolerance"
          type="number"
          step="any"
          min="0"
          max="50"
          className="w-24 border p-1"
          value={tolerance}
          onChange={(e) => setTolerance(e.target.value)}
        />
        {canCombineCash && (
          <PolicyToggle
            label={t('strategy.targets.cashWithShortGilts')}
            checked={cashWithShort}
            onChange={setCashWithShort}
          />
        )}
        <PolicyToggle
          label={t('strategy.targets.commodityEquitiesAsCommodity')}
          checked={producersCommodity}
          onChange={setProducersCommodity}
        />
        <PolicyToggle
          label={t('strategy.targets.groupPositionsByTicker')}
          checked={groupByTicker}
          onChange={setGroupByTicker}
        />
        <button
          type="button"
          onClick={() => setDraft((d) => draftFromCurrent(plan, d.split))}
          className="rounded bg-[var(--surface-muted-bg)] px-2 py-1 text-[var(--surface-card-color)]"
        >
          {t('strategy.targets.startFromCurrent')}
        </button>
        <button
          type="submit"
          disabled={!totalOk || saving}
          className="rounded bg-blue-500 px-4 py-2 text-white disabled:opacity-50"
        >
          {saving ? t('strategy.saving') : t('strategy.targets.save')}
        </button>
      </div>
      {error && (
        <p className="mt-2 break-words text-sm text-red-600">{error}</p>
      )}
    </form>
  );
}

function SuggestedInstrument({ trade }: { trade: RebalanceTrade }) {
  const { t } = useTranslation();
  if (!trade.ticker) return <>{t('strategy.trades.chooseInstrument')}</>;
  return (
    <Link
      to={`/research/${encodeURIComponent(trade.ticker)}`}
      className="underline"
    >
      {trade.name ? (
        <>
          {trade.name}{' '}
          <span className="text-[var(--surface-muted-color)]">
            ({trade.ticker})
          </span>
        </>
      ) : (
        trade.ticker
      )}
    </Link>
  );
}

function TradeTable({ trades }: { trades: RebalanceTrade[] }) {
  const { t } = useTranslation();
  return (
    <table className="w-full border-collapse">
      <thead>
        <tr>
          <th className="px-2 py-1 text-left">
            {t('strategy.trades.col.action')}
          </th>
          <th className="px-2 py-1 text-left">
            {t('strategy.trades.col.assetClass')}
          </th>
          <th className="px-2 py-1 text-right">
            {t('strategy.trades.col.amount')}
          </th>
          <th className="px-2 py-1 text-left">
            {t('strategy.trades.col.suggested')}
          </th>
        </tr>
      </thead>
      <tbody>
        {trades.map((trade, index) => (
          <tr key={`${trade.action}-${trade.asset_class}-${index}`}>
            <td
              className={`px-2 py-1 ${trade.action === 'buy' ? 'text-green-600' : 'text-red-600'}`}
            >
              {trade.action.toUpperCase()}
            </td>
            <td className="px-2 py-1">
              {allocationKeyLabel(trade.asset_class)}
            </td>
            <td className="px-2 py-1 text-right">{gbp.format(trade.amount)}</td>
            <td className="px-2 py-1">
              <SuggestedInstrument trade={trade} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SuggestedTrades({
  plan,
  owner,
  title,
}: {
  owner: string;
  plan: RebalancePlan;
  title?: string;
}) {
  const { t } = useTranslation();
  const byAccount = useMemo(() => {
    const groups = new Map<
      string,
      { label: string; trades: RebalanceTrade[] }
    >();
    for (const trade of plan.trades) {
      const group = groups.get(trade.account_id) ?? {
        label: trade.account,
        trades: [],
      };
      group.trades.push(trade);
      groups.set(trade.account_id, group);
    }
    return [...groups.entries()];
  }, [plan.trades]);

  return (
    <section
      className="mb-6"
      aria-label={
        title
          ? t('strategy.trades.sleeveHeading', { sleeve: title })
          : t('strategy.trades.title')
      }
    >
      <h2 className="mb-2 text-xl">
        {title
          ? t('strategy.trades.sleeveHeading', { sleeve: title })
          : t('strategy.trades.heading')}
      </h2>
      <p className="mb-2 text-xs text-[var(--surface-muted-color)]">
        {t('strategy.trades.help')}
      </p>
      {byAccount.length === 0 ? (
        <EmptyState message={t('strategy.trades.none')} />
      ) : (
        byAccount.map(([id, group]) => (
          <div key={id} className="mb-4 overflow-x-auto">
            <h3 className="mb-1 font-medium">
              <AccountLink owner={owner} account={id}>
                {group.label}
              </AccountLink>
            </h3>
            <TradeTable trades={group.trades} />
          </div>
        ))
      )}
    </section>
  );
}

function NewCashPlanner({
  owner,
  accounts,
  sleeves,
  accountIds = [],
}: {
  owner: string;
  accounts: RebalanceAccount[];
  sleeves?: RebalanceSleeveRow[];
  /** Accounts the page is scoped to; empty means all. */
  accountIds?: string[];
}) {
  const { t } = useTranslation();
  const [amount, setAmount] = useState('');
  // Nothing can be bought in a cash ISA or savings account (#12056).
  const investable = useMemo(
    () => accounts.filter((a) => !a.cash_only),
    [accounts]
  );
  const [accountId, setAccountId] = useState(investable[0]?.id ?? '');
  const [sleeveId, setSleeveId] = useState('core');
  const [result, setResult] = useState<NewCashPlan | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Account ids are stable file stems (#9496), so a reloaded plan keeps the
  // selection. If the selected account is gone, fall back to the first one
  // rather than keep an id the select no longer shows and the API rejects.
  useEffect(() => {
    if (!investable.some((a) => a.id === accountId)) {
      setAccountId(investable[0]?.id ?? '');
    }
  }, [investable, accountId]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const value = parseFloat(amount);
      setResult(
        await (accountIds.length
          ? getNewCashPlan(
              owner,
              value,
              accountId,
              sleeves?.length ? sleeveId : undefined,
              accountIds
            )
          : sleeves?.length
            ? getNewCashPlan(owner, value, accountId, sleeveId)
            : getNewCashPlan(owner, value, accountId))
      );
    } catch (err) {
      setResult(null);
      setError(errorText(err));
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="mb-6"
      aria-label={t('strategy.newCash.title')}
    >
      <h2 className="mb-2 text-xl">{t('strategy.newCash.title')}</h2>
      <p className="mb-2 text-xs text-[var(--surface-muted-color)]">
        {t('strategy.newCash.help')}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-sm" htmlFor="new-cash-amount">
          {t('strategy.newCash.amount')}
        </label>
        <input
          id="new-cash-amount"
          type="number"
          step="any"
          min="0"
          className="w-32 border p-1"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <label className="text-sm" htmlFor="new-cash-account">
          {t('strategy.newCash.intoAccount')}
        </label>
        <select
          id="new-cash-account"
          className="rounded border p-1"
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
        >
          {investable.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
        {sleeves && sleeves.length > 1 && (
          <>
            <label className="text-sm" htmlFor="new-cash-sleeve">
              {t('strategy.newCash.forSleeve')}
            </label>
            <select
              id="new-cash-sleeve"
              className="rounded border p-1"
              value={sleeveId}
              onChange={(e) => setSleeveId(e.target.value)}
            >
              {sleeves.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.id === 'core' ? t('sleeves.core') : s.name}
                </option>
              ))}
            </select>
          </>
        )}
        <button
          type="submit"
          disabled={!(parseFloat(amount) > 0) || !accountId}
          className="rounded bg-blue-500 px-4 py-2 text-white disabled:opacity-50"
        >
          {t('strategy.newCash.plan')}
        </button>
      </div>
      {investable.length === 0 && (
        <p className="mt-2 text-sm">{t('strategy.newCash.noAccounts')}</p>
      )}
      {error && (
        <p className="mt-2 break-words text-sm text-red-600">{error}</p>
      )}
      {result && (
        <div className="mt-3 overflow-x-auto">
          {result.trades.length > 0 && <TradeTable trades={result.trades} />}
          {result.keep_as_cash > 0 && (
            <p className="mt-1 text-sm">
              {t('strategy.newCash.keepAsCash', {
                amount: gbp.format(result.keep_as_cash),
              })}
            </p>
          )}
        </div>
      )}
    </form>
  );
}

/** Drift and trades for every sleeve but the core, which the page shows first (#9813). */
function OtherSleevePlans({
  sleeves,
  owner,
}: {
  sleeves?: RebalanceSleeveRow[];
  owner: string;
}) {
  return (
    <>
      {(sleeves ?? []).map((row) =>
        row.plan ? (
          <div key={row.id}>
            <DriftTable plan={row.plan} owner={owner} title={row.name} />
            {row.plan.notes.length > 0 && (
              <ul className="mb-6 list-disc pl-5 text-sm text-amber-700 dark:text-amber-300">
                {row.plan.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            )}
            <SuggestedTrades plan={row.plan} owner={owner} title={row.name} />
          </div>
        ) : null
      )}
    </>
  );
}

export default function Strategy() {
  const { t } = useTranslation();
  const { owners, ownersError, selectedOwner, selectOwner } =
    useOwnerSelection();
  // Empty selection = all accounts (the default); reset when the owner changes.
  const [selectedAccounts, setSelectedAccounts] = useState<string[]>([]);
  useEffect(() => {
    setSelectedAccounts([]);
  }, [selectedOwner]);
  const { plan, loading, error, reload } = useRebalancePlan(
    selectedOwner,
    selectedAccounts
  );
  const availableAccounts = plan?.available_accounts ?? [];
  const strategies = useStrategies(selectedOwner);
  const reloadStrategies = strategies.reload;
  const hasPolicy = plan != null && Object.keys(plan.policy.targets).length > 0;
  const current = useMemo(() => (plan ? currentWeights(plan) : {}), [plan]);
  const coreTitle = plan?.sleeves?.length ? t('sleeves.core') : undefined;
  const ownerLookup = useMemo(() => createOwnerDisplayLookup(owners), [owners]);
  const [compareChoice, setCompareChoice] = useState('');
  // Comparing an owner with themselves means nothing, so that choice is off.
  const compareOwner = compareChoice === selectedOwner ? '' : compareChoice;

  // Targets and the active strategy's "modified" flag change together.
  // The investment plan panel (PlanPanel) is hidden for now: it did not stay
  // in sync with the applied strategy. The /plans API and MCP tools remain.
  // The plan-drift brief (#10475) is a dated snapshot, so it is shown here,
  // and the decision journal (#10481) below writes to the plan's decisions.
  const reloadAll = useCallback(async () => {
    await Promise.all([reload(), reloadStrategies()]);
  }, [reload, reloadStrategies]);

  return (
    <div className="container mx-auto p-4">
      <h2 className="mb-4 text-xl md:text-2xl">{t('strategy.title')}</h2>
      <p className="mb-4 text-sm text-[var(--surface-muted-color)]">
        {t('strategy.intro')}
      </p>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <label className="text-sm font-medium" htmlFor="rebalance-owner-select">
          {t('strategy.owner')}
        </label>
        <select
          id="rebalance-owner-select"
          className="rounded border p-1"
          value={selectedOwner}
          onChange={(e) => selectOwner(e.target.value)}
          disabled={owners.length === 0}
        >
          {owners.length === 0 && (
            <option value="">{t('strategy.noOwners')}</option>
          )}
          {owners.map((owner) => (
            <option key={owner.owner} value={owner.owner}>
              {getOwnerDisplayName(ownerLookup, owner.owner)}
            </option>
          ))}
        </select>
        <ViewingOwner owners={owners} owner={selectedOwner} />
        {owners.length > 1 && (
          <>
            <label
              className="text-sm font-medium"
              htmlFor="rebalance-compare-select"
            >
              {t('strategy.compare.with')}
            </label>
            <select
              id="rebalance-compare-select"
              className="rounded border p-1"
              value={compareOwner}
              onChange={(e) => setCompareChoice(e.target.value)}
            >
              <option value="">{t('strategy.compare.nobody')}</option>
              {owners
                .filter((o) => o.owner !== selectedOwner)
                .map((o) => (
                  <option key={o.owner} value={o.owner}>
                    {getOwnerDisplayName(ownerLookup, o.owner)}
                  </option>
                ))}
            </select>
          </>
        )}
        {loading && (
          <span className="text-xs text-[var(--surface-muted-color)]">
            {t('strategy.loading')}
          </span>
        )}
      </div>
      {availableAccounts.length > 1 && (
        <AccountPicker
          label={t('strategy.accounts.label')}
          help={t('strategy.accounts.help')}
          accounts={availableAccounts}
          selected={selectedAccounts}
          onChange={setSelectedAccounts}
        />
      )}
      {ownersError && (
        <p className="mb-4 break-words text-sm text-red-600">{ownersError}</p>
      )}
      {error && (
        <p className="mb-4 break-words text-red-600 [overflow-wrap:anywhere]">
          {error}
        </p>
      )}
      {strategies.error && (
        <p className="mb-4 break-words text-sm text-red-600">
          {strategies.error}
        </p>
      )}
      {compareOwner && plan && (
        <StrategyCompare
          key={`compare-${selectedOwner}-${compareOwner}`}
          owner={selectedOwner}
          other={compareOwner}
          ownerName={getOwnerDisplayName(ownerLookup, selectedOwner)}
          otherName={getOwnerDisplayName(ownerLookup, compareOwner)}
          accountIds={selectedAccounts}
          basePlan={plan}
          strategyName={strategies.data?.active?.name}
        />
      )}
      {strategies.data && (
        <StrategyLibrary
          owner={selectedOwner}
          ownerLookup={ownerLookup}
          data={strategies.data}
          current={current}
          hasTargets={hasPolicy}
          onChanged={reloadAll}
        />
      )}
      {strategies.data && selectedOwner && (
        <StrategyStressPanel
          key={`stress-${selectedOwner}`}
          owner={selectedOwner}
          data={strategies.data}
          hasTargets={hasPolicy}
          onChanged={reloadAll}
        />
      )}
      {strategies.data && (
        <SleevesPanel
          owner={selectedOwner}
          strategies={strategies.data.strategies}
          planSleeves={plan?.sleeves}
          onChanged={reloadAll}
        />
      )}
      {selectedOwner && <PlanBriefCard owner={selectedOwner} />}
      {plan && (
        <>
          <DriftTable plan={plan} owner={selectedOwner} title={coreTitle} />
          <PriceTimeNote
            quoteTime={plan.price_times?.quote_time}
            closeDate={plan.price_times?.close_date}
            className="-mt-5 mb-6 text-xs text-[var(--surface-muted-color)]"
          />
          {plan.notes.length > 0 && (
            <ul
              className="mb-6 list-disc pl-5 text-sm text-amber-700 dark:text-amber-300"
              aria-label={t('strategy.notes')}
            >
              {plan.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          )}
          <TargetEditor owner={selectedOwner} plan={plan} onSaved={reloadAll} />
          {hasPolicy ? (
            <>
              <SuggestedTrades plan={plan} owner={selectedOwner} title={coreTitle} />
              <NewCashPlanner
                key={`${selectedOwner}:${selectedAccounts.join(',')}`}
                accountIds={selectedAccounts}
                owner={selectedOwner}
                accounts={plan.accounts}
                sleeves={plan.sleeves}
              />
            </>
          ) : (
            <EmptyState message={t('strategy.emptyPolicy')} />
          )}
          <OtherSleevePlans sleeves={plan.sleeves} owner={selectedOwner} />
          <CashDeploymentCard
            key={selectedOwner}
            owner={selectedOwner}
            accounts={plan.accounts}
          />
        </>
      )}
      {selectedOwner && (
        <DecisionJournal
          key={`journal-${selectedOwner}`}
          owner={selectedOwner}
        />
      )}
    </div>
  );
}

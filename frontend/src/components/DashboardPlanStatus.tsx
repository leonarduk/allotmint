import { useContext, useEffect, useMemo, useState } from 'react';
import { getOwners } from '../api';
import { RouteContext } from '../RouteContext';
import { useDefaultOwner } from '../hooks/useDefaultOwner';
import { pensionSettingsSaved } from '../hooks/usePensionSettings';
import { usePlanGaps, type PlanPerson } from '../hooks/usePlanGaps';
import type { Account, OwnerSummary } from '../types';
import {
  readLastPlan,
  writeLastPlan,
  type LastPlan,
} from '../utils/lastPlanStore';
import { sanitizeOwners } from '../utils/owners';
import { createPortfolioLoader } from '../utils/portfolioLoader';
import {
  loadSavedPlan,
  type SavedInputs,
  type SavedPlan,
} from '../utils/savedPlan';
import { PlanStatusView, type PlanStatusState } from './PlanStatusCard';

const planPeople = (ids: string[], owners: OwnerSummary[]): PlanPerson[] =>
  ids.filter(Boolean).map((owner) => ({
    owner,
    name: owners.find((o) => o.owner === owner)?.full_name?.trim() || owner,
  }));

/** What is known while the forecasts run: who for, and their last status. */
type Pending = SavedInputs & { owner: string; last: LastPlan | null };

/** The saved plan, run in the background, with what can be shown meanwhile. */
function useSavedPlan(owner: string, owners: OwnerSummary[] | null) {
  const [saved, setSaved] = useState<SavedPlan | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  // One portfolio request per person for this owner's view (#12122).
  const view = useMemo(
    () => ({ owner, load: createPortfolioLoader() }),
    [owner]
  );
  useEffect(() => {
    if (!view.owner || !owners) return;
    let current = true;
    setSaved(null);
    setPending(null);
    const run = () =>
      loadSavedPlan(view.owner, owners, {
        loadPortfolio: view.load,
        onInputs: (inputs) => {
          if (!current) return;
          const last = readLastPlan(view.owner, inputs.inputs);
          setPending({ owner: view.owner, ...inputs, last });
        },
      });
    // A change made on Pension Forecast just before leaving it must be in.
    void pensionSettingsSaved()
      .then(run)
      .then((result) => {
        if (!current) return;
        setSaved(result);
        if (result.kind !== 'ready') return;
        writeLastPlan(result.owner, result.inputs, {
          settings: result.settings,
          plan: result.plan,
          people: planPeople([result.owner, result.partner], owners),
          computedAt: Date.now(),
        });
      });
    return () => {
      current = false;
    };
  }, [view, owners]);
  return {
    saved: saved?.owner === owner ? saved : null,
    pending: pending?.owner === owner ? pending : null,
    loadPortfolio: view.load,
  };
}

/** The card's state: the fresh result, else the stored one, else what is awaited. */
function planState(
  saved: SavedPlan | null,
  pending: Pending | null,
  owners: OwnerSummary[] | null
): PlanStatusState {
  const last = pending?.last;
  const asOf = last && {
    at: last.computedAt,
    refreshing: !saved,
    error: saved?.kind === 'error' ? saved.message : undefined,
  };
  if (last && asOf && saved?.kind !== 'ready') {
    const { settings, plan, people } = last;
    return { kind: 'ready', settings, plan, people, asOf };
  }
  if (!saved) {
    const names = pending
      ? planPeople([pending.owner, pending.partner], owners ?? [])
      : undefined;
    return { kind: 'loading', waitingFor: names?.map((p) => p.name) };
  }
  if (saved.kind === 'ready') {
    const { settings, plan, owner, partner } = saved;
    const people = planPeople([owner, partner], owners ?? []);
    return { kind: 'ready', settings, plan, people };
  }
  return saved.kind === 'needsSalary'
    ? { kind: 'needsSalary' }
    : { kind: 'error', message: saved.message };
}

/** Goes up each time `value` is replaced, but not when it first arrives. */
function useReplacementCount(value: unknown): number {
  const [seen, setSeen] = useState({ value, count: 0 });
  if (value !== undefined && value !== seen.value) {
    const count = seen.value === undefined ? seen.count : seen.count + 1;
    setSeen({ value, count });
  }
  return seen.count;
}

type Props = {
  /** The Dashboard's accounts: the data checks run again when it refetches. */
  portfolioAccounts?: Account[];
};

/**
 * The plan status on the Dashboard: the owner Pension Forecast opens on, with
 * their saved partner, run in the background so the Dashboard never waits.
 */
export default function DashboardPlanStatus({ portfolioAccounts }: Props) {
  // Read directly, so the card also renders where no route provider is set.
  const selectedOwner = useContext(RouteContext)?.selectedOwner;
  const [owners, setOwners] = useState<OwnerSummary[] | null>(null);
  useEffect(() => {
    let current = true;
    getOwners()
      .then((list) => current && setOwners(sanitizeOwners(list)))
      .catch(() => current && setOwners([]));
    return () => {
      current = false;
    };
  }, []);
  const owner = useDefaultOwner(owners ?? [], selectedOwner);
  const { saved, pending, loadPortfolio } = useSavedPlan(owner, owners);
  const ready = saved?.kind === 'ready' ? saved : null;
  const people = useMemo(
    () =>
      ready && owners ? planPeople([ready.owner, ready.partner], owners) : [],
    [ready, owners]
  );
  const gapBase = useMemo(
    () =>
      ready
        ? {
            owner: ready.owner,
            settings: ready.settings,
            people,
            forecasts: ready.forecasts,
          }
        : null,
    [ready, people]
  );
  const gaps = usePlanGaps(
    gapBase,
    useReplacementCount(portfolioAccounts),
    loadPortfolio
  );
  if (owners !== null && owners.length === 0) return null;
  const state = planState(saved, pending, owners);
  return <PlanStatusView state={state} gaps={gaps} where="dashboard" />;
}

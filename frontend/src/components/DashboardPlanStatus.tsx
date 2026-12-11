import { useContext, useEffect, useMemo, useState } from 'react';
import { getOwners } from '../api';
import { RouteContext } from '../RouteContext';
import { useDefaultOwner } from '../hooks/useDefaultOwner';
import { usePlanGaps } from '../hooks/usePlanGaps';
import { publishPlanVerdictChange } from '../lib/planVerdictFeed';
import type { Account, OwnerSummary } from '../types';
import { sanitizeOwners } from '../utils/owners';
import { trackPlanVerdict } from '../utils/planVerdictHistory';
import { loadSavedPlan, type SavedPlan } from '../utils/savedPlan';
import { PlanStatusView, type PlanStatusState } from './PlanStatusCard';

const planPeople = (
  plan: SavedPlan & { kind: 'ready' },
  owners: OwnerSummary[]
) =>
  [plan.owner, plan.partner].filter(Boolean).map((owner) => ({
    owner,
    name: owners.find((o) => o.owner === owner)?.full_name?.trim() || owner,
  }));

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
 * Each run is also stored and compared with the last visit's, for the
 * since-last-visit digest (#12079).
 */
export default function DashboardPlanStatus({ portfolioAccounts }: Props) {
  // Read directly, so the card also renders where no route provider is set.
  const selectedOwner = useContext(RouteContext)?.selectedOwner;
  const [owners, setOwners] = useState<OwnerSummary[] | null>(null);
  const [saved, setSaved] = useState<SavedPlan | null>(null);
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
  useEffect(() => {
    if (!owner || !owners) return;
    let current = true;
    setSaved(null);
    publishPlanVerdictChange(null);
    loadSavedPlan(owner, owners).then((result) => {
      if (!current) return;
      setSaved(result);
      // trackPlanVerdict never rejects; it stores this verdict even if the
      // card is gone by the time it finishes.
      void trackPlanVerdict(result).then((change) => {
        if (current) publishPlanVerdictChange(change);
      });
    });
    return () => {
      current = false;
    };
  }, [owner, owners]);
  const ready = saved?.kind === 'ready' && saved.owner === owner ? saved : null;
  const people = useMemo(
    () => (ready && owners ? planPeople(ready, owners) : []),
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
  const gaps = usePlanGaps(gapBase, useReplacementCount(portfolioAccounts));
  if (owners !== null && owners.length === 0) return null;
  const state: PlanStatusState =
    !saved || saved.owner !== owner
      ? { kind: 'loading' }
      : saved.kind === 'ready'
        ? { kind: 'ready', settings: saved.settings, plan: saved.plan, people }
        : saved.kind === 'needsSalary'
          ? { kind: 'needsSalary' }
          : { kind: 'error', message: saved.message };
  return <PlanStatusView state={state} gaps={gaps} where="dashboard" />;
}

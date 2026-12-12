import { useContext, useEffect, useState } from 'react';
import { getOwners } from '../api';
import { RouteContext } from '../RouteContext';
import { useDefaultOwner } from '../hooks/useDefaultOwner';
import { useSavedPlanStatus } from '../hooks/useSavedPlanStatus';
import { publishPlanVerdictChange } from '../lib/planVerdictFeed';
import type { Account, OwnerSummary } from '../types';
import { sanitizeOwners } from '../utils/owners';
import { trackPlanVerdict } from '../utils/planVerdictHistory';
import { PlanStatusView } from './PlanStatusCard';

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
  const { state, gaps, saved } = useSavedPlanStatus(
    owner,
    owners,
    useReplacementCount(portfolioAccounts)
  );
  useEffect(() => {
    publishPlanVerdictChange(null);
    if (!saved) return;
    let current = true;
    // trackPlanVerdict never rejects; it stores this verdict even if the
    // card is gone by the time it finishes.
    void trackPlanVerdict(saved).then((change) => {
      if (current) publishPlanVerdictChange(change);
    });
    return () => {
      current = false;
    };
  }, [saved]);
  if (owners !== null && owners.length === 0) return null;
  return (
    <PlanStatusView
      state={state}
      gaps={gaps}
      where="dashboard"
      owner={owner || undefined}
    />
  );
}

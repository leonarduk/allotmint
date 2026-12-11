import { useContext, useEffect, useState } from 'react';
import { getOwners } from '../api';
import { RouteContext } from '../RouteContext';
import { useDefaultOwner } from '../hooks/useDefaultOwner';
import { useSavedPlanStatus } from '../hooks/useSavedPlanStatus';
import type { OwnerSummary } from '../types';
import { sanitizeOwners } from '../utils/owners';
import { PlanStatusView } from './PlanStatusCard';

/**
 * The plan status on the Dashboard: the owner Pension Forecast opens on, with
 * their saved partner, run in the background so the Dashboard never waits.
 */
export default function DashboardPlanStatus() {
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
  const { state, gaps } = useSavedPlanStatus(owner, owners);
  if (owners !== null && owners.length === 0) return null;
  return <PlanStatusView state={state} gaps={gaps} where="dashboard" />;
}

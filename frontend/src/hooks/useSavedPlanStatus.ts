import { useEffect, useMemo, useState } from 'react';
import type { PlanStatusState } from '../components/PlanStatusCard';
import type { OwnerSummary } from '../types';
import {
  loadSavedPlan,
  type PlanParty,
  type SavedPlan,
} from '../utils/savedPlan';
import { usePlanGaps, type PlanGap, type PlanPerson } from './usePlanGaps';

/** The plan's people, owner first, with the accounts recorded for each. */
export function planPeople(
  ids: string[],
  owners: OwnerSummary[]
): PlanPerson[] {
  return ids.filter(Boolean).map((id) => {
    const summary = owners.find((o) => o.owner === id);
    return {
      owner: id,
      name: summary?.full_name?.trim() || id,
      accounts: summary?.accounts.length,
    };
  });
}

const partyOf = (saved: SavedPlan): PlanParty | undefined =>
  saved.kind === 'error' ? saved.party : saved;

function statusOf(
  saved: SavedPlan | null,
  people: PlanPerson[]
): PlanStatusState {
  if (!saved) return { kind: 'loading' };
  if (saved.kind === 'ready') {
    return {
      kind: 'ready',
      settings: saved.settings,
      plan: saved.plan,
      people,
    };
  }
  if (saved.kind === 'needsSalary') return { kind: 'needsSalary' };
  return { kind: 'error', message: saved.message };
}

/**
 * `owner`'s saved plan, run in the background as the plan status shows it
 * (#12071), with its data gaps. The Dashboard and the end of the guided setup
 * (#12078) both show it from here. `gapReloads` goes up to check the same
 * plan's gaps again, as when the Dashboard's accounts refetch. `saved` is the
 * run itself, null while it loads; the Dashboard stores its verdict (#12079).
 */
export function useSavedPlanStatus(
  owner: string,
  owners: OwnerSummary[] | null,
  gapReloads = 0
): {
  state: PlanStatusState;
  gaps: PlanGap[] | null;
  saved: SavedPlan | null;
} {
  const [saved, setSaved] = useState<SavedPlan | null>(null);
  useEffect(() => {
    if (!owner || !owners) return;
    let current = true;
    setSaved(null);
    void loadSavedPlan(owner, owners).then((result) => {
      if (current) setSaved(result);
    });
    return () => {
      current = false;
    };
  }, [owner, owners]);
  // Never another owner's result while the next one loads.
  const mine = saved?.owner === owner ? saved : null;
  const party = mine ? partyOf(mine) : undefined;
  const people = useMemo(
    () =>
      party && owners ? planPeople([party.owner, party.partner], owners) : [],
    [party, owners]
  );
  const gapBase = useMemo(
    () =>
      party
        ? {
            owner: party.owner,
            settings: party.settings,
            partnerSettings: party.partnerSettings,
            people,
            forecasts: mine?.kind === 'ready' ? mine.forecasts : [],
          }
        : null,
    [party, people, mine]
  );
  const gaps = usePlanGaps(gapBase, gapReloads);
  return { state: statusOf(mine, people), gaps, saved: mine };
}

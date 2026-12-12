import { useEffect, useMemo, useState } from 'react';
import type { PlanStatusState } from '../components/PlanStatusCard';
import type { OwnerSummary } from '../types';
import {
  readLastPlan,
  writeLastPlan,
  type LastPlan,
} from '../utils/lastPlanStore';
import { createPortfolioLoader } from '../utils/portfolioLoader';
import {
  loadSavedPlan,
  type PlanParty,
  type SavedInputs,
  type SavedPlan,
} from '../utils/savedPlan';
import { pensionSettingsSaved } from './usePensionSettings';
import {
  usePlanGapResult,
  type PlanGap,
  type PlanGapResult,
  type PlanPerson,
} from './usePlanGaps';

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

/** What is known while the forecasts run: who for, and their last status. */
type Pending = SavedInputs & { owner: string; last: LastPlan | null };

/** The card's state: the fresh result, else the stored one, else what is awaited. */
function statusOf(
  saved: SavedPlan | null,
  people: PlanPerson[],
  pending: Pending | null,
  owners: OwnerSummary[] | null
): PlanStatusState {
  const last = pending?.last;
  if (last && saved?.kind !== 'ready') {
    const { settings, plan, computedAt } = last;
    const asOf = {
      at: computedAt,
      refreshing: !saved,
      error: saved?.kind === 'error' ? saved.message : undefined,
    };
    return { kind: 'ready', settings, plan, people: last.people, asOf };
  }
  if (!saved) {
    const names = pending
      ? planPeople([pending.owner, pending.partner], owners ?? [])
      : undefined;
    return { kind: 'loading', waitingFor: names?.map((p) => p.name) };
  }
  if (saved.kind === 'ready') {
    const { settings, plan } = saved;
    return { kind: 'ready', settings, plan, people };
  }
  if (saved.kind === 'needsSalary') return { kind: 'needsSalary' };
  return { kind: 'error', message: saved.message };
}

/**
 * Run `owner`'s saved plan, keeping the result to show next time (#12122).
 * `view` shares one portfolio request per person for as long as the owner does
 * not change. Neither result is ever another owner's.
 */
function useSavedPlanRun(owner: string, owners: OwnerSummary[] | null) {
  const [saved, setSaved] = useState<SavedPlan | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const view = useMemo(
    () => ({ owner, load: createPortfolioLoader() }),
    [owner]
  );
  useEffect(() => {
    if (!view.owner || !owners) return;
    let current = true;
    setSaved(null);
    setPending(null);
    const onInputs = (inputs: SavedInputs) => {
      if (!current) return;
      const last = readLastPlan(view.owner, inputs.inputs);
      setPending({ owner: view.owner, ...inputs, last });
    };
    // A change made on Pension Forecast just before leaving it must be in.
    void pensionSettingsSaved()
      .then(() =>
        loadSavedPlan(view.owner, owners, {
          loadPortfolio: view.load,
          onInputs,
        })
      )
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

/**
 * `owner`'s saved plan, run in the background as the plan status shows it
 * (#12071), with its data gaps. The Dashboard and the end of the guided setup
 * (#12078) both show it from here. Until the run ends, the last result for the
 * same saved inputs is shown with its time. `gapReloads` goes up to check the
 * same plan's gaps again, as when the Dashboard's accounts refetch. `saved` is
 * this visit's own run, null until it ends (never the stored last result); the
 * Dashboard stores its verdict (#12079).
 */
export function useSavedPlanStatus(
  owner: string,
  owners: OwnerSummary[] | null,
  gapReloads = 0
): {
  state: PlanStatusState;
  gaps: PlanGap[] | null;
  saved: SavedPlan | null;
  /** `gaps` with the kinds that could not be checked. */
  checked: PlanGapResult | null;
} {
  const { saved, pending, loadPortfolio } = useSavedPlanRun(owner, owners);
  const party = saved ? partyOf(saved) : undefined;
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
            forecasts: saved?.kind === 'ready' ? saved.forecasts : [],
          }
        : null,
    [party, people, saved]
  );
  const checked = usePlanGapResult(gapBase, gapReloads, loadPortfolio);
  const gaps = checked?.gaps ?? null;
  return {
    state: statusOf(saved, people, pending, owners),
    gaps,
    saved,
    checked,
  };
}

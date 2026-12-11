import { useEffect, useMemo, useState } from 'react';
import type { OwnerSummary } from '../types';
import { createPortfolioLoader } from '../utils/portfolioLoader';
import { loadSavedPlan, type SavedPlan } from '../utils/savedPlan';
import { pensionSettingsSaved } from './usePensionSettings';
import { usePlanGaps, type PlanGap, type PlanPerson } from './usePlanGaps';
import { planPeople } from './useSavedPlanStatus';

/**
 * `owner`'s saved plan, run as Pension Forecast runs it, with the people in it
 * and its data gaps. `saved` is null until this owner's result arrives, so one
 * owner's figures are never shown under another's name. `owners` must keep the
 * same reference between renders, or the plan is loaded again each time.
 */
export function useSavedPlan(
  owner: string,
  owners: OwnerSummary[]
): {
  saved: SavedPlan | null;
  people: PlanPerson[];
  gaps: PlanGap[] | null;
} {
  const [result, setResult] = useState<SavedPlan | null>(null);
  // One portfolio request per person for this owner's view (#12122).
  const view = useMemo(
    () => ({ owner, load: createPortfolioLoader() }),
    [owner]
  );
  useEffect(() => {
    if (!view.owner) return;
    let current = true;
    setResult(null);
    // A change made on Pension Forecast just before leaving it must be in.
    void pensionSettingsSaved()
      .then(() =>
        loadSavedPlan(view.owner, owners, { loadPortfolio: view.load })
      )
      .then((next) => {
        if (current) setResult(next);
      });
    return () => {
      current = false;
    };
  }, [view, owners]);
  const saved = result?.owner === owner ? result : null;
  const ready = saved?.kind === 'ready' ? saved : null;
  // As the plan status builds them, so both check the same inputs (#12078).
  const people = useMemo(
    () => (ready ? planPeople([ready.owner, ready.partner], owners) : []),
    [ready, owners]
  );
  const gapBase = useMemo(
    () =>
      ready
        ? {
            owner: ready.owner,
            settings: ready.settings,
            partnerSettings: ready.partnerSettings,
            people,
            forecasts: ready.forecasts,
          }
        : null,
    [ready, people]
  );
  return { saved, people, gaps: usePlanGaps(gapBase, 0, view.load) };
}

import { useEffect, useState } from 'react';
import { recordPlanVerdict } from '../api';
import { publishPlanSinceVisit } from '../lib/planVerdictFeed';
import type { VerdictChange } from '../lib/planVerdictChange';
import {
  checkKeys,
  clearedCount,
  settingsChangedSince,
} from '../utils/planSinceVisit';
import {
  trackPlanVerdict,
  type TrackedVisit,
} from '../utils/planVerdictHistory';
import type { SavedPlan } from '../utils/savedPlan';
import type { PlanGapResult } from './usePlanGaps';

type Tracked = TrackedVisit & {
  saved: SavedPlan;
  change: VerdictChange | null;
  settingsChanged: boolean | null;
};

/** Compare and store this visit's verdict once the saved plan has run. */
function useTrackedVisit(saved: SavedPlan | null): Tracked | null {
  const [tracked, setTracked] = useState<Tracked | null>(null);
  useEffect(() => {
    publishPlanSinceVisit(null);
    if (saved?.kind !== 'ready') return;
    let current = true;
    let visit: TrackedVisit | undefined;
    // trackPlanVerdict never rejects; it stores this verdict even if the
    // card is gone by the time it finishes.
    void trackPlanVerdict(saved, undefined, (found) => {
      visit = found;
    }).then(async (change) => {
      if (!visit) return;
      const settingsChanged = visit.baseline
        ? await settingsChangedSince(
            [saved.owner, saved.partner].filter(Boolean),
            visit.baseline.recorded_at
          )
        : null;
      if (current) {
        setTracked({ ...visit, saved, change, settingsChanged });
      }
    });
    return () => {
      current = false;
    };
  }, [saved]);
  return tracked?.saved === saved ? tracked : null;
}

/**
 * The since-last-visit digest's plan lines (#12079, #12188), published as they
 * become known. `checked` is null until the data checks have run; their gaps
 * are then stored with this visit's verdict for the next one to compare with.
 */
export function usePlanSinceVisit(
  saved: SavedPlan | null,
  checked: PlanGapResult | null
): void {
  const tracked = useTrackedVisit(saved);
  // A string, so the same gaps worked out again are not stored again.
  const checks = checked ? JSON.stringify(checkKeys(checked.gaps)) : null;
  const unchecked = JSON.stringify(checked?.unchecked ?? []);
  useEffect(() => {
    // An earlier verdict that could not be read is not "no earlier check".
    if (!tracked || tracked.baseline === undefined) return;
    const { baseline, snapshot, change, settingsChanged } = tracked;
    const keys = checks === null ? null : (JSON.parse(checks) as string[]);
    publishPlanSinceVisit({
      current: snapshot.verdict,
      change,
      settingsChanged,
      cleared:
        baseline && keys
          ? clearedCount(
              baseline,
              keys,
              snapshot.inputs,
              JSON.parse(unchecked) as PlanGapResult['unchecked']
            )
          : null,
    });
  }, [tracked, checks, unchecked]);
  useEffect(() => {
    if (!tracked?.saved || tracked.saved.kind !== 'ready' || checks === null) {
      return;
    }
    // Within the visit this replaces the snapshot just stored.
    recordPlanVerdict(tracked.saved.owner, {
      ...tracked.snapshot,
      checks: JSON.parse(checks) as string[],
    }).catch((err: unknown) => {
      console.warn('Could not store the plan status checks', err);
    });
  }, [tracked, checks]);
}

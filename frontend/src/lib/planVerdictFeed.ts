import { useSyncExternalStore } from 'react';
import type { VerdictChange, VerdictOutcome } from './planVerdictChange';

/**
 * Hands the retirement verdict's change (#12079) from the Dashboard's plan
 * status, which loads the saved plan anyway (#12071), to the since-last-visit
 * digest, so the plan is loaded and run once per Dashboard visit. Tiny on
 * purpose: the digest imports it on the Dashboard's first load.
 */

/** What the digest says about the plan since the last visit (#12188). */
export type PlanSinceVisit = {
  current: VerdictOutcome;
  /** Null when there is no earlier verdict to compare with. */
  change: VerdictChange | null;
  /** Plan status gaps gone since then; null when that cannot be told. */
  cleared: number | null;
  /** Whether saved plan settings changed since then; null when unknown. */
  settingsChanged: boolean | null;
};

let latest: PlanSinceVisit | null = null;
const listeners = new Set<() => void>();

/** Publish what to show; null when there is nothing to show. */
export function publishPlanSinceVisit(visit: PlanSinceVisit | null): void {
  latest = visit;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The latest published line, re-rendering when a new one is published. */
export function usePlanSinceVisitFeed(): PlanSinceVisit | null {
  return useSyncExternalStore(
    subscribe,
    () => latest,
    () => null
  );
}

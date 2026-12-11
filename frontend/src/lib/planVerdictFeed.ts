import { useSyncExternalStore } from 'react';
import type { VerdictChange } from './planVerdictChange';

/**
 * Hands the retirement verdict's change (#12079) from the Dashboard's plan
 * status, which loads the saved plan anyway (#12071), to the since-last-visit
 * digest, so the plan is loaded and run once per Dashboard visit. Tiny on
 * purpose: the digest imports it on the Dashboard's first load.
 */

let latest: VerdictChange | null = null;
const listeners = new Set<() => void>();

/** Publish the change to show; null when there is nothing to compare or show. */
export function publishPlanVerdictChange(change: VerdictChange | null): void {
  latest = change;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The latest published change, re-rendering when a new one is published. */
export function usePlanVerdictChange(): VerdictChange | null {
  return useSyncExternalStore(
    subscribe,
    () => latest,
    () => null
  );
}

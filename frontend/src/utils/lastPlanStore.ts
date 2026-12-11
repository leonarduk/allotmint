import type { PensionForecastSettings } from '../api';
import { isLogout, onAuthChange } from '../authEvents';
import type { PlanPerson } from '../hooks/usePlanGaps';
import { planVerdict, type PlanInput } from './savedPlan';

/**
 * The last plan status worked out for each owner (#12122), so it can be shown
 * with its time while the forecasts run again. It is kept in this browser only.
 *
 * What is stored is what the verdict is worked out from (the forecast answers,
 * savings and settings), never its wording or its derived figures, so a change
 * to either applies to a stored plan too. An entry is returned only for the
 * saved inputs it was made with.
 */

const PREFIX = 'allotmint.lastPlan.';
/** Bump when `PlanInput` changes so that an old entry could not be read. */
const VERSION = 1;

export type LastPlan = {
  settings: PensionForecastSettings;
  plan: PlanInput;
  people: PlanPerson[];
  /** `Date.now()` when the forecasts behind it came back. */
  computedAt: number;
};

type Entry = LastPlan & { version: number; inputs: string };

/** JSON with object keys in a fixed order, so equal inputs give equal text. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b))
        )
      : item
  );

/** FNV-1a: enough to tell saved inputs apart, without keeping a copy. */
function hash(text: string): string {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    value = Math.imul(value ^ text.charCodeAt(index), 0x01000193);
  }
  return (value >>> 0).toString(36);
}

/** Identifies the saved inputs of the owner and, when planning together, partner. */
export function planInputsHash(
  settings: PensionForecastSettings,
  partner?: { owner: string; settings: PensionForecastSettings }
): string {
  return hash(canonical([settings, partner?.owner, partner?.settings]));
}

/**
 * The stored plan for `owner` made with these inputs, or null. An entry that can
 * no longer be worked out into a verdict counts as none.
 */
export function readLastPlan(owner: string, inputs: string): LastPlan | null {
  try {
    const raw = localStorage.getItem(PREFIX + owner);
    if (!raw) return null;
    const entry = JSON.parse(raw) as Entry;
    if (entry.version !== VERSION || entry.inputs !== inputs) return null;
    planVerdict(entry.plan, new Date(entry.computedAt));
    return entry;
  } catch (error) {
    console.warn('The last plan status could not be read', error);
    return null;
  }
}

/**
 * Keep `owner`'s plan status. A plan whose savings could not be loaded is not
 * kept, nor is one with no verdict, which replaces any older entry.
 */
export function writeLastPlan(
  owner: string,
  inputs: string,
  last: Omit<LastPlan, 'plan'> & { plan: PlanInput | null }
): void {
  try {
    if (!last.plan) localStorage.removeItem(PREFIX + owner);
    if (!last.plan || !('total' in last.plan.isas)) return;
    const entry: Entry = {
      ...last,
      plan: last.plan,
      version: VERSION,
      inputs,
    };
    localStorage.setItem(PREFIX + owner, JSON.stringify(entry));
  } catch (error) {
    // Storage full or blocked: the next visit simply waits for the forecast.
    console.warn('The plan status could not be kept', error);
  }
}

/** Drop every stored plan: they belong to whoever was signed in. */
export function clearLastPlans(): void {
  try {
    Object.keys(localStorage)
      .filter((key) => key.startsWith(PREFIX))
      .forEach((key) => localStorage.removeItem(key));
  } catch (error) {
    console.warn('Stored plan statuses could not be cleared', error);
  }
}

onAuthChange((change) => {
  if (isLogout(change)) clearLastPlans();
});

// Draft state for the strategy page's target editors (#9543, #9653). A
// splittable class (Equity, Bond, Commodity) is targeted either as a whole or by its sub-classes; the
// backend rejects a policy that does both, so only the active level is saved.
import {
  SUB_ASSET_CLASSES,
  allocationKeyLabel,
  assetClassOption,
} from './assetClass';
import type { RebalancePlan } from '../types';

/** Canonical asset classes, matching backend ASSET_CLASSES / ASSET_CLASS_LABELS. */
export const ASSET_CLASSES: Array<{ key: string; label: string }> = [
  assetClassOption('equity'),
  assetClassOption('bond'),
  assetClassOption('cash'),
  assetClassOption('commodity'),
  assetClassOption('property'),
  assetClassOption('multi-asset'),
];

const ALL_KEYS = ASSET_CLASSES.flatMap(({ key }) => [
  key,
  ...(SUB_ASSET_CLASSES[key] ?? []).map((sub) => sub.key),
]);

export interface TargetDraft {
  /** Raw input text for every class and sub-class key. */
  values: Record<string, string>;
  /** Classes currently targeted by sub-class. */
  split: string[];
}

/**
 * Current-weight marker for an equity style with no target of its own: the
 * Drift table counts its holdings in Broad equity, so it has no weight (#12011).
 */
export const IN_BROAD_EQUITY = 'in_broad_equity';

/** Percent held per class and sub-class key, as the target editors show it. */
export type CurrentWeights = Record<string, number | typeof IN_BROAD_EQUITY>;

const parsePct = (value: string | undefined): number => {
  const parsed = parseFloat(value ?? '');
  return Number.isFinite(parsed) ? parsed : 0;
};

const round2 = (value: number): number => Math.round(value * 100) / 100;

function draftValues(weights: CurrentWeights): Record<string, string> {
  return Object.fromEntries(
    ALL_KEYS.map((key) => {
      const weight = weights[key];
      return [key, typeof weight === 'number' ? String(weight) : ''];
    })
  );
}

/** Draft for a saved policy: a class is split when any sub-class has a target. */
export function draftFromTargets(targets: Record<string, number>): TargetDraft {
  const split = Object.keys(SUB_ASSET_CLASSES).filter((parent) =>
    SUB_ASSET_CLASSES[parent].some((sub) => targets[sub.key] != null)
  );
  return { values: draftValues(targets), split };
}

/** Keys whose inputs count towards the total, in display order. */
export function activeKeys(split: string[]): string[] {
  return ASSET_CLASSES.flatMap(({ key }) =>
    split.includes(key) ? SUB_ASSET_CLASSES[key].map((sub) => sub.key) : [key]
  );
}

/** Sum of a split class's sub-class inputs. */
export function splitTotal(draft: TargetDraft, parent: string): number {
  return (SUB_ASSET_CLASSES[parent] ?? []).reduce(
    (sum, sub) => sum + parsePct(draft.values[sub.key]),
    0
  );
}

export function draftTotal(draft: TargetDraft): number {
  return activeKeys(draft.split).reduce(
    (sum, key) => sum + parsePct(draft.values[key]),
    0
  );
}

/** Whether the active-level inputs total 100% (two-decimal slack, as the backend). */
export function draftTotalOk(draft: TargetDraft): boolean {
  return Math.abs(draftTotal(draft) - 100) <= 0.01;
}

/** Positive targets at the active level, as sent to the backend. */
export function targetsFromDraft(draft: TargetDraft): Record<string, number> {
  const targets: Record<string, number> = {};
  for (const key of activeKeys(draft.split)) {
    const value = parsePct(draft.values[key]);
    if (value > 0) targets[key] = value;
  }
  return targets;
}

/**
 * Split ``parent`` into sub-classes, or combine it back. Combining carries
 * the sub-class total into the class input so the overall total is kept.
 */
export function toggleSplit(draft: TargetDraft, parent: string): TargetDraft {
  if (!draft.split.includes(parent)) {
    return { ...draft, split: [...draft.split, parent] };
  }
  const anySubSet = SUB_ASSET_CLASSES[parent].some((sub) =>
    draft.values[sub.key]?.trim()
  );
  const values = anySubSet
    ? { ...draft.values, [parent]: String(round2(splitTotal(draft, parent))) }
    : draft.values;
  return { values, split: draft.split.filter((p) => p !== parent) };
}

/**
 * Current weight (percent) of every class and held sub-class. A split
 * class's weight is the sum of its sub-class rows, including holdings with
 * no known sub-class. Each holding is counted once: a style the Drift table
 * folds into Broad equity is marked ``IN_BROAD_EQUITY`` instead.
 */
export function currentWeights(plan: RebalancePlan): CurrentWeights {
  const weights: Record<string, number> = {};
  for (const row of plan.sub_classes ?? []) {
    weights[row.parent] = round2((weights[row.parent] ?? 0) + row.current_pct);
    if (row.asset_class !== row.parent)
      weights[row.asset_class] = row.current_pct;
  }
  for (const row of plan.classes) {
    if (row.parent == null) weights[row.asset_class] = row.current_pct;
  }
  // The Drift table's own weights win (#11866): it folds an untargeted equity
  // style into Broad equity and counts cash with Short gilts when the policy
  // says so, so the same class shows one weight on both tables.
  for (const row of plan.classes) {
    if (row.parent != null && row.asset_class !== row.parent)
      weights[row.asset_class] = row.current_pct;
  }
  for (const total of plan.class_totals ?? []) {
    weights[total.asset_class] = total.current_pct;
  }
  return { ...weights, ...foldedStyles(plan) };
}

/**
 * Held equity styles with no Drift row of their own while Equity is targeted
 * by sub-class: their holdings are already in Broad equity's weight.
 */
function foldedStyles(plan: RebalancePlan): CurrentWeights {
  const driftKeys = new Set(plan.classes.map((row) => row.asset_class));
  if (!plan.classes.some((row) => row.parent === 'equity')) return {};
  return Object.fromEntries(
    (plan.sub_classes ?? [])
      .filter(
        (row) => row.parent === 'equity' && !driftKeys.has(row.asset_class)
      )
      .map((row) => [row.asset_class, IN_BROAD_EQUITY])
  );
}

/** Fill every input from the current allocation, keeping the split choice. */
export function draftFromCurrent(
  plan: RebalancePlan,
  split: string[]
): TargetDraft {
  return { values: draftValues(currentWeights(plan)), split };
}

const targetPct = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 });

/** Every class and sub-class key in display order (stored targets are key-sorted). */
const KEY_ORDER = ASSET_CLASSES.flatMap(({ key }) => [
  key,
  ...(SUB_ASSET_CLASSES[key] ?? []).map((sub) => sub.key),
]);
export const keyRank = (key: string) => {
  const rank = KEY_ORDER.indexOf(key);
  return rank < 0 ? KEY_ORDER.length : rank;
};

/** "Equity 60% · Bond › Long gilts 40%": a target set on one line, in display order. */
export function formatStrategyTargets(targets: Record<string, number>): string {
  return Object.entries(targets)
    .sort(([a], [b]) => keyRank(a) - keyRank(b))
    .map(
      ([key, value]) => `${allocationKeyLabel(key)} ${targetPct.format(value)}%`
    )
    .join(' · ');
}

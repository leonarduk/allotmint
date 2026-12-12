import { getPensionPlanHistory, type PlanVerdictSnapshot } from '../api';
import type { PlanGap, PlanGapResult } from '../hooks/usePlanGaps';

/**
 * What the user did since the last check (#12188), from data already held: the
 * plan status gaps stored with each verdict, and the plan's change log (#12123).
 */

/** A gap's identity from one visit to the next; its figures may move. */
function checkKey(gap: PlanGap): string {
  if (gap.kind === 'staleAccount') return `${gap.kind}:${gap.row.key}`;
  // A missing readiness run and an out-of-date one are the same check.
  if (gap.kind === 'readinessMissing' || gap.kind === 'readinessStale') {
    return 'readiness';
  }
  return 'owner' in gap ? `${gap.kind}:${gap.owner}` : gap.kind;
}

/** `datesUnchecked` says a lookup failed; it is not a check to be cleared. */
export const checkKeys = (gaps: PlanGap[]): string[] =>
  Array.from(
    new Set(gaps.filter((gap) => gap.kind !== 'datesUnchecked').map(checkKey))
  );

/** Whether a stored key belongs to a kind that could not be checked this time. */
const isUnchecked = (key: string, unchecked: PlanGapResult['unchecked']) =>
  unchecked.some((kind) => {
    const prefix = kind.startsWith('readiness') ? 'readiness' : kind;
    return key === prefix || key.startsWith(`${prefix}:`);
  });

const peopleIn = (inputs: unknown): string =>
  ((inputs as { people?: { owner?: string }[] } | null)?.people ?? [])
    .map((person) => person.owner)
    .sort()
    .join('|');

/**
 * How many of the earlier visit's gaps are gone. Null when it stored none to
 * compare, or planned with different people, whose gaps left with them.
 */
export function clearedCount(
  baseline: PlanVerdictSnapshot,
  checks: string[],
  inputs: unknown,
  unchecked: PlanGapResult['unchecked'] = []
): number | null {
  if (!baseline.checks || peopleIn(baseline.inputs) !== peopleIn(inputs)) {
    return null;
  }
  return baseline.checks.filter(
    (key) => !checks.includes(key) && !isUnchecked(key, unchecked)
  ).length;
}

/** Whether any of these people's saved plan changed since; null when unknown. */
export async function settingsChangedSince(
  owners: string[],
  since: string
): Promise<boolean | null> {
  try {
    const histories = await Promise.all(owners.map(getPensionPlanHistory));
    return histories.some((history) =>
      history.entries.some(
        (entry) => !entry.undone && Date.parse(entry.at) > Date.parse(since)
      )
    );
  } catch (err) {
    console.warn('The plan change log could not be read', err);
    return null;
  }
}

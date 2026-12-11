import type { PensionForecastSettings } from '../api';
import { householdBudget, monthlyExpenses } from './expenses';

/**
 * The inputs the retirement answer depends on that are not recorded (#12078).
 * The guided setup asks for them, and the plan status (#12071) lists the same
 * ones through `planGaps`, so the two can never disagree about what is
 * missing. Facts only: each names what is missing, never what to do.
 */

/** The guided setup's steps, in the order it asks them. */
export const SETUP_STEPS = [
  'you',
  'accounts',
  'ages',
  'budget',
  'pensions',
  'partner',
] as const;

export type SetupStepId = (typeof SETUP_STEPS)[number];

export type SetupGap =
  | { kind: 'noAccounts'; owner: string; name: string }
  | { kind: 'noDob'; owner: string; name: string }
  | { kind: 'noRetirementAge'; owner: string; name: string }
  /** The household's: `owner` is whose plan it is. */
  | { kind: 'noBudget'; owner: string }
  | { kind: 'noStatePension'; owner: string; name: string };

export type SetupGapKind = SetupGap['kind'];

/** The setup step that asks for what each gap is missing. */
export const SETUP_GAP_STEP: Record<SetupGapKind, SetupStepId> = {
  noAccounts: 'accounts',
  noDob: 'ages',
  noRetirementAge: 'ages',
  noBudget: 'budget',
  noStatePension: 'pensions',
};

export const isSetupGap = (gap: { kind: string }): gap is SetupGap =>
  Object.hasOwn(SETUP_GAP_STEP, gap.kind);

/** One person in the plan, with what is recorded for them. */
export type SetupPerson = {
  owner: string;
  name: string;
  /** Their own saved forecast settings. */
  settings: PensionForecastSettings;
  /** How many accounts are recorded for them; undefined when unknown. */
  accounts?: number;
  /** Null when no date of birth is recorded; undefined when unknown. */
  dob: string | null | undefined;
};

/** Whether the household has any spending recorded, now or for retirement. */
export function hasBudget(
  own: PensionForecastSettings,
  partner?: PensionForecastSettings
): boolean {
  return (
    own.monthly_spending !== undefined ||
    monthlyExpenses(householdBudget(own, partner)) !== undefined
  );
}

function personGaps(person: SetupPerson): SetupGap[] {
  const who = { owner: person.owner, name: person.name };
  const gaps: SetupGap[] = [];
  if (person.accounts === 0) gaps.push({ kind: 'noAccounts', ...who });
  if (person.dob === null) gaps.push({ kind: 'noDob', ...who });
  if (person.settings.retirement_age === undefined) {
    gaps.push({ kind: 'noRetirementAge', ...who });
  }
  if (person.settings.state_pension_annual === undefined) {
    gaps.push({ kind: 'noStatePension', ...who });
  }
  return gaps;
}

/**
 * The setup inputs missing for a plan's people (the plan owner first, then a
 * partner), in setup order. Something not known (a failed lookup) is never
 * reported as missing.
 */
export function setupGaps(people: SetupPerson[]): SetupGap[] {
  if (people.length === 0) return [];
  const gaps = people.flatMap(personGaps);
  if (!hasBudget(people[0].settings, people[1]?.settings)) {
    gaps.push({ kind: 'noBudget', owner: people[0].owner });
  }
  const order = (gap: SetupGap) =>
    SETUP_STEPS.indexOf(SETUP_GAP_STEP[gap.kind]);
  // Stable, so each person's gaps keep their order within a step.
  return gaps.sort((a, b) => order(a) - order(b));
}

/** The gaps a setup step is about, for the person being set up. */
export function stepGaps(
  gaps: readonly { kind: string; owner?: string }[],
  step: SetupStepId,
  owner: string
): SetupGap[] {
  return gaps
    .filter(isSetupGap)
    .filter(
      (gap) =>
        SETUP_GAP_STEP[gap.kind] === step &&
        (!('owner' in gap) || gap.owner === owner)
    );
}

/** Where the setup is: one of its steps, or the finish screen. */
export type SetupPlace = SetupStepId | 'done';

/** The place named in the setup's `?step=`, or its first step. */
export function setupPlace(value: string | null): SetupPlace {
  if (value === 'done') return value;
  return SETUP_STEPS.find((step) => step === value) ?? 'you';
}

/** The guided setup at the step that asks for `gap`'s input. */
export function setupStepPath(gap: SetupGap): string {
  const params = new URLSearchParams({
    owner: gap.owner,
    step: SETUP_GAP_STEP[gap.kind],
  });
  return `/pension/setup?${params}`;
}

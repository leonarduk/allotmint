import { useEffect, useState } from 'react';
import {
  getAllowances,
  getPensionProfile,
  getPortfolio,
  getRetirementReadinessLatest,
  type PensionForecastResponse,
  type PensionForecastSettings,
  type PensionProfileResponse,
  type RetirementReadinessReport,
} from '../api';
import { computeFundCharges } from '../lib/fundCharges';
import { staleInputs } from '../components/retirementReadinessSummary';
import { setupGaps, type SetupGap } from '../utils/setupGaps';

/** A person whose data the plan uses. */
export type PlanPerson = {
  owner: string;
  name: string;
  /** How many accounts are recorded for them; undefined when unknown. */
  accounts?: number;
};

/**
 * Data the plan rests on that the app knows is missing or out of date
 * (#12071). Facts only: each says what is missing, never what to do. The
 * inputs the guided setup asks for come first, from the check the setup
 * itself uses (#12078), so the two always list the same ones.
 */
export type PlanGap =
  | SetupGap
  | { kind: 'unreadRecords'; owner: string; name: string }
  | {
      kind: 'contributionsBelow';
      owner: string;
      name: string;
      planned: number;
      recorded: number;
    }
  | { kind: 'unknownCharges'; unknown: number; total: number }
  | { kind: 'readinessMissing' }
  | { kind: 'readinessStale'; runDate: string };

type Allowances = Awaited<ReturnType<typeof getAllowances>>;
type Portfolio = Awaited<ReturnType<typeof getPortfolio>>;

/** A recorded shortfall under a pound is rounding, not a gap. */
const CONTRIBUTION_GAP_MIN_GBP = 1;

/** What the gap checks were given; a failed lookup is null and claims nothing. */
export type PlanGapInputs = {
  owner: string;
  settings: PensionForecastSettings;
  /** The partner's own saved settings, when planning together. */
  partnerSettings?: PensionForecastSettings;
  /** The plan owner first, then any partner. */
  people: PlanPerson[];
  /** Each person's forecast response, in `people` order; none if it failed. */
  forecasts: Pick<PensionForecastResponse, 'unread_pension_records'>[];
  /** Each person's age facts: null when no date of birth is recorded. */
  profiles: (PensionProfileResponse | null | undefined)[];
  allowances: (Allowances | null)[];
  portfolios: (Portfolio | null)[];
  /** The latest readiness run; null when none is stored, undefined if unknown. */
  readiness: RetirementReadinessReport | null | undefined;
};

/** Each person with what is recorded for them, as the setup check reads it. */
const setupPeople = (inputs: PlanGapInputs) =>
  inputs.people.map((person, index) => {
    const profile = inputs.profiles[index];
    return {
      ...person,
      settings: (index === 0 ? inputs.settings : inputs.partnerSettings) ?? {},
      dob: profile === undefined ? undefined : (profile?.dob ?? null),
    };
  });

/** The gaps those inputs show, most basic first. */
export function planGaps(inputs: PlanGapInputs): PlanGap[] {
  const gaps: PlanGap[] = setupGaps(setupPeople(inputs));
  inputs.people.forEach(({ owner, name }, index) => {
    if (inputs.forecasts[index]?.unread_pension_records?.length) {
      gaps.push({ kind: 'unreadRecords', owner, name });
    }
  });
  inputs.people.forEach(({ owner, name }, index) => {
    const planned = inputs.allowances[index]?.planned_pension;
    if (!planned || planned.unreadable || planned.recorded_gbp == null) return;
    const gap = planned.planned_to_date_gbp - planned.recorded_gbp;
    if (gap >= CONTRIBUTION_GAP_MIN_GBP) {
      gaps.push({
        kind: 'contributionsBelow',
        owner,
        name,
        planned: planned.planned_to_date_gbp,
        recorded: planned.recorded_gbp,
      });
    }
  });
  const loaded = inputs.portfolios.filter((p): p is Portfolio => p !== null);
  if (loaded.length > 0) {
    const charges = computeFundCharges(loaded.flatMap((p) => p.accounts));
    if (charges.unknownCount > 0) {
      gaps.push({
        kind: 'unknownCharges',
        unknown: charges.unknownCount,
        total: charges.holdingCount,
      });
    }
  }
  if (inputs.readiness === null) gaps.push({ kind: 'readinessMissing' });
  else if (
    inputs.readiness &&
    staleInputs(inputs.readiness.inputs, inputs.settings).length > 0
  ) {
    gaps.push({ kind: 'readinessStale', runDate: inputs.readiness.run_date });
  }
  return gaps;
}

const orNull = <T>(promise: Promise<T>) =>
  promise.catch((ex: unknown) => {
    console.warn('Plan status: a data check could not load', ex);
    return null;
  });

/** Age facts; null when no date of birth is recorded, undefined if unknown. */
async function profileOf(owner: string) {
  try {
    return await getPensionProfile(owner);
  } catch (ex) {
    // The backend answers 400 when the owner has no usable date of birth.
    if ((ex as { status?: unknown } | null)?.status === 400) return null;
    console.warn('Plan status: age facts could not load', ex);
    return undefined;
  }
}

async function latestReadiness(owner: string) {
  try {
    return await getRetirementReadinessLatest(owner);
  } catch (ex) {
    // 404 = no run stored yet; anything else leaves the state unknown.
    if ((ex as { status?: unknown } | null)?.status === 404) return null;
    console.warn('Plan status: the readiness run could not load', ex);
    return undefined;
  }
}

/**
 * The plan's data gaps, loaded in the background; null until they arrive.
 * `key` changes whenever the plan does, so stale gaps are never shown.
 */
export function usePlanGaps(
  base: Omit<
    PlanGapInputs,
    'allowances' | 'portfolios' | 'readiness' | 'profiles'
  > | null
): PlanGap[] | null {
  const [result, setResult] = useState<{
    base: typeof base;
    gaps: PlanGap[];
  } | null>(null);
  useEffect(() => {
    if (!base) return;
    let current = true;
    Promise.all([
      Promise.all(base.people.map((p) => orNull(getAllowances(p.owner)))),
      Promise.all(base.people.map((p) => orNull(getPortfolio(p.owner)))),
      latestReadiness(base.owner),
      Promise.all(base.people.map((p) => profileOf(p.owner))),
    ]).then(([allowances, portfolios, readiness, profiles]) => {
      if (current) {
        setResult({
          base,
          gaps: planGaps({
            ...base,
            allowances,
            portfolios,
            readiness,
            profiles,
          }),
        });
      }
    });
    return () => {
      current = false;
    };
  }, [base]);
  return result && result.base === base ? result.gaps : null;
}

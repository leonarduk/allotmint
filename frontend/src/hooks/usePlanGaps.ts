import { useEffect, useState } from 'react';
import {
  getAllowances,
  getPortfolio,
  getRetirementReadinessLatest,
  type PensionForecastResponse,
  type PensionForecastSettings,
  type RetirementReadinessReport,
} from '../api';
import { computeFundCharges } from '../lib/fundCharges';
import { staleInputs } from '../components/retirementReadinessSummary';

/** A person whose data the plan uses. */
export type PlanPerson = { owner: string; name: string };

/**
 * Data the plan rests on that the app knows is missing or out of date
 * (#12071). Facts only: each says what is missing, never what to do.
 */
export type PlanGap =
  | { kind: 'notSaved' }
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
  people: PlanPerson[];
  /** Each person's forecast response, in `people` order. */
  forecasts: Pick<PensionForecastResponse, 'unread_pension_records'>[];
  allowances: (Allowances | null)[];
  portfolios: (Portfolio | null)[];
  /** The latest readiness run; null when none is stored, undefined if unknown. */
  readiness: RetirementReadinessReport | null | undefined;
};

/** The gaps those inputs show, most basic first. */
export function planGaps(inputs: PlanGapInputs): PlanGap[] {
  const gaps: PlanGap[] = [];
  if (Object.keys(inputs.settings).length === 0)
    gaps.push({ kind: 'notSaved' });
  inputs.people.forEach((person, index) => {
    if (inputs.forecasts[index]?.unread_pension_records?.length) {
      gaps.push({ kind: 'unreadRecords', ...person });
    }
  });
  inputs.people.forEach((person, index) => {
    const planned = inputs.allowances[index]?.planned_pension;
    if (!planned || planned.unreadable || planned.recorded_gbp == null) return;
    const gap = planned.planned_to_date_gbp - planned.recorded_gbp;
    if (gap >= CONTRIBUTION_GAP_MIN_GBP) {
      gaps.push({
        kind: 'contributionsBelow',
        ...person,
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
  base: Omit<PlanGapInputs, 'allowances' | 'portfolios' | 'readiness'> | null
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
    ]).then(([allowances, portfolios, readiness]) => {
      if (current) {
        setResult({
          base,
          gaps: planGaps({ ...base, allowances, portfolios, readiness }),
        });
      }
    });
    return () => {
      current = false;
    };
  }, [base]);
  return result && result.base === base ? result.gaps : null;
}

import { useEffect, useMemo, useState } from 'react';
import {
  getAllowances,
  getPortfolio,
  getRetirementReadinessLatest,
  type PensionForecastResponse,
  type PensionForecastSettings,
  type RetirementReadinessReport,
} from '../api';
import { useConfig } from '../ConfigContext';
import {
  buildAccountFreshness,
  DEFAULT_STALE_AFTER_DAYS,
  type AccountFreshness,
} from '../lib/dataFreshness';
import { localDateISO } from '../lib/date';
import { loadFreshnessSources } from '../lib/freshnessSources';
import { computeFundCharges } from '../lib/fundCharges';
import { staleInputs } from '../components/retirementReadinessSummary';
import { accountLabel } from '../utils/accountTypes';
import type { PortfolioLoader } from '../utils/portfolioLoader';
import { useDismissedAccounts } from './useDismissedAccounts';

/** A person whose data the plan uses. */
export type PlanPerson = { owner: string; name: string };

/**
 * Data the plan rests on that the app knows is missing or out of date
 * (#12071). Facts only: each says what is missing, never what to do.
 */
export type PlanGap =
  | { kind: 'notSaved' }
  | { kind: 'unreadRecords'; owner: string; name: string }
  /** An out-of-date or never reconciled account (#12075). */
  | { kind: 'staleAccount'; name: string; row: AccountFreshness }
  /** Some account dates could not be loaded, so none can be ruled out. */
  | { kind: 'datesUnchecked' }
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
  /** The plan's accounts, without those the user said not to flag. */
  accounts?: AccountFreshness[];
  /** A portfolio, ledger or the run history failed to load. */
  datesUnchecked?: boolean;
};

function accountGaps({
  accounts = [],
  people,
  datesUnchecked,
}: PlanGapInputs): PlanGap[] {
  const flagged: PlanGap[] = accounts
    .filter((row) => row.stale || row.neverReconciled)
    .map((row) => {
      const person = people.find((p) => p.owner === row.owner);
      const name = `${person?.name ?? row.owner} · ${accountLabel(row.account)}`;
      return { kind: 'staleAccount', name, row };
    });
  return datesUnchecked ? [...flagged, { kind: 'datesUnchecked' }] : flagged;
}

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
  gaps.push(...accountGaps(inputs));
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

type GapBase = Omit<
  PlanGapInputs,
  'allowances' | 'portfolios' | 'readiness' | 'accounts' | 'datesUnchecked'
>;

async function loadGapData(base: GapBase, load: PortfolioLoader) {
  const [allowances, portfolios, readiness, sources] = await Promise.all([
    Promise.all(base.people.map((p) => orNull(getAllowances(p.owner)))),
    Promise.all(base.people.map((p) => orNull(load(p.owner)))),
    latestReadiness(base.owner),
    loadFreshnessSources(base.people.map((p) => p.owner)),
  ]);
  return { allowances, portfolios, readiness, sources };
}

/** Each loaded portfolio's accounts, marked with whose they are. */
const planAccounts = (people: PlanPerson[], portfolios: (Portfolio | null)[]) =>
  portfolios.flatMap((portfolio, index) =>
    (portfolio?.accounts ?? []).map((account) => ({
      ...account,
      owner: people[index].owner,
    }))
  );

/**
 * The plan's data gaps, loaded in the background; null until they arrive.
 * `key` changes whenever the plan does, so stale gaps are never shown.
 * `reloads` goes up when the same plan's account data has changed.
 * `loadPortfolio` shares the view's portfolio requests (#12122).
 */
export function usePlanGaps(
  base: GapBase | null,
  reloads = 0,
  loadPortfolio: PortfolioLoader = getPortfolio
): PlanGap[] | null {
  const [result, setResult] = useState<{
    base: GapBase;
    data: Awaited<ReturnType<typeof loadGapData>>;
  } | null>(null);
  const { dataStaleAfterDays = DEFAULT_STALE_AFTER_DAYS } = useConfig();
  const [dismissed] = useDismissedAccounts();
  useEffect(() => {
    if (!base) return;
    let current = true;
    // Changed account data is read again, not taken from the view's copy.
    loadGapData(base, reloads ? getPortfolio : loadPortfolio).then((data) => {
      if (current) setResult({ base, data });
    });
    return () => {
      current = false;
    };
  }, [base, reloads, loadPortfolio]);
  // Worked out here so a changed threshold or dismissal needs no reload.
  return useMemo(() => {
    if (!result || result.base !== base) return null;
    const { sources, ...data } = result.data;
    const accounts = buildAccountFreshness({
      accounts: planAccounts(base.people, data.portfolios),
      ...sources,
      staleAfterDays: dataStaleAfterDays,
      today: localDateISO(),
    }).filter((row) => !dismissed.has(row.key));
    const datesUnchecked =
      data.portfolios.includes(null) ||
      sources.runs === null ||
      base.people.some((p) => !sources.transactions.has(p.owner.toLowerCase()));
    return planGaps({ ...base, ...data, accounts, datesUnchecked });
  }, [result, base, dataStaleAfterDays, dismissed]);
}

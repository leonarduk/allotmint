import { useEffect, useMemo, useState } from 'react';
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
import { accountLabel, pensionAccountKind } from '../utils/accountTypes';
import type { PortfolioLoader } from '../utils/portfolioLoader';
import { isSetupGap, setupGaps, type SetupGap } from '../utils/setupGaps';
import { useBalanceChecks, withBalanceChecks } from './useBalanceChecks';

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
 * inputs the guided setup asks for come from the check the setup itself uses
 * (#12078), so the two always list the same ones.
 */
export type PlanGap =
  | SetupGap
  | { kind: 'unreadRecords'; owner: string; name: string }
  /** An out-of-date account that has been checked before (#12075). */
  | { kind: 'staleAccount'; name: string; row: AccountFreshness }
  /** How many accounts have never been checked: one line for all (#12183). */
  | { kind: 'neverChecked'; count: number; stale: boolean }
  /** Some account dates could not be loaded, so none can be ruled out. */
  | { kind: 'datesUnchecked' }
  | {
      kind: 'contributionsBelow';
      owner: string;
      name: string;
      planned: number;
      recorded: number;
      /** Their first open pension account, to record a payment into. */
      account?: string;
    }
  | { kind: 'unknownCharges'; unknown: number; total: number }
  | { kind: 'readinessMissing'; owner: string }
  | { kind: 'readinessStale'; owner: string; runDate: string };

/** The gaps found, and the kinds a failed lookup left unchecked (#12188). */
export type PlanGapResult = { gaps: PlanGap[]; unchecked: PlanGap['kind'][] };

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
  /** The plan's accounts. */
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
    .filter((row) => row.stale && !row.neverReconciled)
    .map((row) => {
      const person = people.find((p) => p.owner === row.owner);
      const name = `${person?.name ?? row.owner} · ${accountLabel(row.account)}`;
      return { kind: 'staleAccount', name, row };
    });
  const unchecked = accounts.filter((row) => row.neverReconciled);
  if (unchecked.length > 0) {
    const stale = unchecked.some((row) => row.stale);
    flagged.push({ kind: 'neverChecked', count: unchecked.length, stale });
  }
  return datesUnchecked ? [...flagged, { kind: 'datesUnchecked' }] : flagged;
}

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

/** A failed lookup claims no gap, which must not then count as one cleared. */
function uncheckedKinds(inputs: PlanGapInputs): PlanGap['kind'][] {
  const kinds: PlanGap['kind'][] = [];
  if (inputs.allowances.includes(null)) kinds.push('contributionsBelow');
  if (inputs.portfolios.includes(null)) kinds.push('unknownCharges');
  if (inputs.datesUnchecked) kinds.push('staleAccount');
  if (inputs.profiles.includes(undefined)) kinds.push('noDob');
  if (inputs.readiness === undefined) {
    kinds.push('readinessMissing', 'readinessStale');
  }
  return kinds;
}

/** The open pension account a contribution would be paid into, if any. */
const pensionAccount = (portfolio: Portfolio | null | undefined) =>
  portfolio?.accounts.find(
    (account) =>
      !account.closed_date &&
      pensionAccountKind(account.account_type) === 'defined-contribution'
  )?.account_type;

/**
 * Which gap to check first, by how much it can move the verdict (#12182):
 * lower comes first. The setup inputs lead, as the forecast assumes a value
 * for each or cannot run. Dates that could not be loaded follow the accounts
 * known to be out of date.
 */
function gapRank(gap: PlanGap): number {
  if (isSetupGap(gap)) return 0;
  switch (gap.kind) {
    case 'contributionsBelow':
      return 1;
    case 'unreadRecords':
      return 2;
    case 'staleAccount':
      return 3;
    case 'neverChecked':
      // Never checked alone, against out of date too.
      return gap.stale ? 3 : 6;
    case 'datesUnchecked':
      return 4;
    case 'readinessStale':
    case 'readinessMissing':
      return 5;
    case 'unknownCharges':
      return 7;
  }
}

/** The gaps those inputs show, in the order to check them (`gapRank`). */
export function planGaps(inputs: PlanGapInputs): PlanGap[] {
  const gaps: PlanGap[] = setupGaps(setupPeople(inputs));
  inputs.people.forEach(({ owner, name }, index) => {
    if (inputs.forecasts[index]?.unread_pension_records?.length) {
      gaps.push({ kind: 'unreadRecords', owner, name });
    }
  });
  gaps.push(...accountGaps(inputs));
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
        account: pensionAccount(inputs.portfolios[index]),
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
  const { owner } = inputs;
  if (inputs.readiness === null) {
    gaps.push({ kind: 'readinessMissing', owner });
  } else if (
    inputs.readiness &&
    staleInputs(inputs.readiness.inputs, inputs.settings).length > 0
  ) {
    const runDate = inputs.readiness.run_date;
    gaps.push({ kind: 'readinessStale', owner, runDate });
  }
  // Stable, so gaps of one rank keep the order they were found in.
  return gaps.sort((a, b) => gapRank(a) - gapRank(b));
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

type GapBase = Omit<
  PlanGapInputs,
  | 'allowances'
  | 'portfolios'
  | 'readiness'
  | 'profiles'
  | 'accounts'
  | 'datesUnchecked'
>;

async function loadGapData(base: GapBase, load: PortfolioLoader) {
  const owners = base.people.map((p) => p.owner);
  const [allowances, portfolios, readiness, profiles, sources] =
    await Promise.all([
      Promise.all(owners.map((owner) => orNull(getAllowances(owner)))),
      Promise.all(owners.map((owner) => orNull(load(owner)))),
      latestReadiness(base.owner),
      Promise.all(owners.map(profileOf)),
      loadFreshnessSources(owners),
    ]);
  return { allowances, portfolios, readiness, profiles, sources };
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
export function usePlanGapResult(
  base: GapBase | null,
  reloads = 0,
  loadPortfolio: PortfolioLoader = getPortfolio
): PlanGapResult | null {
  const [result, setResult] = useState<{
    base: GapBase;
    data: Awaited<ReturnType<typeof loadGapData>>;
  } | null>(null);
  const { dataStaleAfterDays = DEFAULT_STALE_AFTER_DAYS } = useConfig();
  const [confirmed] = useBalanceChecks();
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
  // Worked out here so a changed threshold or balance check needs no reload.
  return useMemo(() => {
    if (!result || result.base !== base) return null;
    const { sources, ...data } = result.data;
    const accounts = buildAccountFreshness({
      accounts: withBalanceChecks(
        planAccounts(base.people, data.portfolios),
        confirmed
      ),
      ...sources,
      staleAfterDays: dataStaleAfterDays,
      today: localDateISO(),
    });
    const datesUnchecked =
      data.portfolios.includes(null) ||
      sources.runs === null ||
      base.people.some((p) => !sources.transactions.has(p.owner.toLowerCase()));
    const inputs = { ...base, ...data, accounts, datesUnchecked };
    return { gaps: planGaps(inputs), unchecked: uncheckedKinds(inputs) };
  }, [result, base, dataStaleAfterDays, confirmed]);
}

/** {@link usePlanGapResult}'s gaps alone. */
export function usePlanGaps(
  base: GapBase | null,
  reloads = 0,
  loadPortfolio: PortfolioLoader = getPortfolio
): PlanGap[] | null {
  return usePlanGapResult(base, reloads, loadPortfolio)?.gaps ?? null;
}

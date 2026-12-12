import {
  getPensionForecast,
  getPlanVerdictBaseline,
  recordPlanVerdict,
  type PensionForecastResponse,
  type PlanVerdictBaseline,
  type PlanVerdictChangeRecord,
  type PlanVerdictFigures,
  type PlanVerdictFlows,
  type PlanVerdictPart,
  type PlanVerdictSnapshot,
} from '../api';
import { wholePoundParts, type VerdictChange } from '../lib/planVerdictChange';
import type { Drawdown } from './drawdown';
import type { Budget } from './expenses';
import { isaSavings } from './isaSavings';
import type { CashflowPerson, SavingsOutlook } from './pensionCashflow';
import {
  planVerdict,
  type ForecastRequest,
  type PlanInput,
  type SavedPlan,
} from './savedPlan';

/**
 * The saved plan's verdict over time (#12079). Each Dashboard visit stores
 * the verdict with the inputs it came from; the next visit re-runs those
 * inputs, swapping one group at a time for today's, so the change in the
 * money at the lowest point (savings plus the pension pots that can be drawn
 * then, as Pension Forecast states it, #12119) splits into causes that add up
 * to it:
 *
 * 1. time: last time's plan run today (time passing, and any recalculation);
 * 2. ledger: its pots plus the money paid in and taken out since;
 * 3. markets: today's pots (what the ledger does not explain is price moves);
 * 4. spending: today's budget and spending;
 * 5. assumptions: today's saved settings, which is today's verdict.
 *
 * Steps 1-4 keep last time's settings, its savings growth rate included,
 * and last time's household: someone who has since left the plan is still
 * run, so their pot's price moves count under markets and their leaving
 * under assumptions. A person whose ledger could not be read leaves the
 * change unsplit, as their payments could not be told from price moves;
 * so do savings that could not be read, then or now, which would otherwise
 * show as a price move.
 *
 * Every step runs the same forecast and cashflow as Pension Forecast
 * (`planVerdict`), so the verdict stored and shown is the page's own.
 */

/** One person as last time's plan ran them, without their forecast's result. */
export type StoredPerson = Omit<CashflowPerson, 'forecast' | 'name'> & {
  request: ForecastRequest;
  /** The pension pot their forecast started from. */
  potGbp: number;
};

export type StoredPlanInputs = {
  version: 1;
  people: StoredPerson[];
  targetAnnual: number;
  budget?: Budget;
  /** Null when the savings could not be read; such inputs are never re-run. */
  savingsGbp: number | null;
  drawdown: Drawdown;
  /** The savings growth rate (#12066); absent before it existed, when savings were flat. */
  savingsGrowthPct?: number;
};

/** Stored inputs that can be re-run: the savings were read. */
export type RunnableInputs = StoredPlanInputs & { savingsGbp: number };

/** The savings the verdict counts: none when they could not be read, as on the page. */
const savingsOf = (plan: PlanInput) =>
  'total' in plan.isas ? plan.isas.total : 0;

/** The savings as read, or null when they could not be. */
const readSavings = (plan: PlanInput) =>
  'total' in plan.isas ? plan.isas.total : null;

/**
 * The money at the plan's lowest point: savings plus the pension pots that can
 * be drawn that year, before any tax. Pension Forecast states it only when it
 * is tighter than the first year; it is tracked either way, so it still moves.
 */
const moneyAtLowest = ({ tightest }: SavingsOutlook) =>
  tightest.savings + tightest.pots;

/** The verdict's figures, from the same outlook Pension Forecast shows. */
export function verdictFigures(
  plan: PlanInput,
  today?: Date
): PlanVerdictFigures | null {
  const { rows, outlook } = planVerdict(plan, today);
  if (!outlook) return null;
  return {
    run_out_year: outlook.runOutYear,
    end_year: rows[rows.length - 1].year,
    lowest_money_gbp: moneyAtLowest(outlook),
    lowest_year: outlook.tightest.year,
    starting_savings_gbp: savingsOf(plan),
    pension_pots_gbp: plan.people.reduce(
      (sum, person) => sum + (person.forecast.pension_pot_gbp ?? 0),
      0
    ),
  };
}

/** What to store so the next visit can re-run this plan. */
export function storedInputs(
  plan: PlanInput,
  requests: ForecastRequest[]
): StoredPlanInputs {
  return {
    version: 1,
    people: plan.people.map(({ forecast, name: _name, ...person }, index) => ({
      ...person,
      request: requests[index],
      potGbp: forecast.pension_pot_gbp,
    })),
    targetAnnual: plan.targetAnnual,
    budget: plan.budget,
    savingsGbp: readSavings(plan),
    drawdown: plan.drawdown,
    savingsGrowthPct: plan.savingsGrowthPct,
  };
}

/** Stored inputs this version can re-run, or null (none, another shape, or unread savings). */
export function readStoredInputs(value: unknown): RunnableInputs | null {
  const inputs = value as Partial<StoredPlanInputs> | null;
  if (
    !inputs ||
    inputs.version !== 1 ||
    !Array.isArray(inputs.people) ||
    inputs.people.length === 0 ||
    typeof inputs.targetAnnual !== 'number' ||
    typeof inputs.savingsGbp !== 'number' ||
    !inputs.drawdown ||
    !(
      inputs.savingsGrowthPct == null ||
      typeof inputs.savingsGrowthPct === 'number'
    )
  ) {
    return null;
  }
  const valid = inputs.people.every(
    (person) =>
      person &&
      typeof person.owner === 'string' &&
      typeof person.potGbp === 'number' &&
      person.request &&
      typeof person.request.deathAge === 'number'
  );
  return valid ? (inputs as RunnableInputs) : null;
}

export type ForecastRun = (
  request: ForecastRequest,
  pensionPotGbp?: number
) => Promise<PensionForecastResponse>;

export type SplitDeps = {
  forecast: ForecastRun;
  /** Today's savings for owners the current plan does not cover. */
  savingsFor: (owners: string[]) => Promise<number>;
  today: Date;
};

type Spending = { targetAnnual: number; budget?: Budget };

const sameOwners = (a: string[], b: string[]) =>
  a.length === b.length && a.every((owner) => b.includes(owner));

/** The spending sent with the plan owner's forecast follows the budget. */
const withSpending = (request: ForecastRequest, spending: Spending) =>
  request.desiredIncomeAnnual === undefined
    ? request
    : { ...request, desiredIncomeAnnual: spending.targetAnnual };

type Rerun = (
  potOf: (person: StoredPerson) => number | undefined,
  savingsGbp: number,
  spending: Spending
) => Promise<number>;

/** Last time's plan, run today with the given pots, savings and spending. */
function rerunner(old: RunnableInputs, deps: SplitDeps): Rerun {
  return async (potOf, savingsGbp, spending) => {
    const forecasts = await Promise.all(
      old.people.map((person) =>
        deps.forecast(withSpending(person.request, spending), potOf(person))
      )
    );
    const plan: PlanInput = {
      people: old.people.map(
        ({ request: _request, potGbp: _pot, ...person }, index) => ({
          ...person,
          name: person.owner,
          forecast: forecasts[index],
        })
      ),
      targetAnnual: spending.targetAnnual,
      budget: spending.budget,
      isas: { total: savingsGbp },
      drawdown: old.drawdown,
      savingsGrowthPct: old.savingsGrowthPct,
    };
    const { outlook } = planVerdict(plan, deps.today);
    if (!outlook) throw new Error('The re-run plan has no savings balance');
    return moneyAtLowest(outlook);
  };
}

const spendingDiffers = (a: Spending, b: Spending) =>
  a.targetAnnual !== b.targetAnnual ||
  JSON.stringify(a.budget ?? null) !== JSON.stringify(b.budget ?? null);

/**
 * The change from `previous` to `current` in the money at the lowest point, one part per
 * cause. The parts are differences between consecutive re-runs, so they add
 * up to the whole change exactly (before rounding).
 */
export async function splitVerdictChange(
  previous: { lowest: number; inputs: RunnableInputs },
  flows: Record<string, PlanVerdictFlows | null>,
  current: { plan: PlanInput; lowest: number },
  deps: SplitDeps
): Promise<Record<PlanVerdictPart, number>> {
  const old = previous.inputs;
  const unread = old.people.filter((person) => flows[person.owner] == null);
  if (unread.length > 0) {
    throw new Error(
      `No ledger for ${unread.map((person) => person.owner).join(', ')}`
    );
  }
  const lowestOf = rerunner(old, deps);
  const before: Spending = {
    targetAnnual: old.targetAnnual,
    budget: old.budget,
  };
  const now: Spending = {
    targetAnnual: current.plan.targetAnnual,
    budget: current.plan.budget,
  };
  const paidIn = (person: StoredPerson) =>
    flows[person.owner]?.pension_gbp ?? 0;
  const savingsIn = old.people.reduce(
    (sum, person) => sum + (flows[person.owner]?.savings_gbp ?? 0),
    0
  );
  const owners = old.people.map((person) => person.owner);
  // Today's pot for anyone still in the plan; the backend reads it for anyone not.
  const potNow = (person: StoredPerson) =>
    current.plan.people.find((p) => p.owner === person.owner)?.forecast
      .pension_pot_gbp;

  const time = await lowestOf(
    (person) => person.potGbp,
    old.savingsGbp,
    before
  );
  const ledger =
    savingsIn === 0 && old.people.every((p) => paidIn(p) === 0)
      ? time
      : await lowestOf(
          (person) => Math.max(0, person.potGbp + paidIn(person)),
          Math.max(0, old.savingsGbp + savingsIn),
          before
        );
  const savingsNow = sameOwners(
    owners,
    current.plan.people.map((p) => p.owner)
  )
    ? readSavings(current.plan)
    : await deps.savingsFor(owners);
  if (savingsNow === null) throw new Error("Today's savings were not read");
  const markets = await lowestOf(potNow, savingsNow, before);
  const spending = spendingDiffers(before, now)
    ? await lowestOf(potNow, savingsNow, now)
    : markets;
  return {
    time: time - previous.lowest,
    ledger: ledger - time,
    markets: markets - ledger,
    spending: spending - markets,
    assumptions: current.lowest - spending,
  };
}

const defaultDeps = (): SplitDeps => ({
  forecast: (request, pensionPotGbp) =>
    getPensionForecast({ ...request, pensionPotGbp }),
  savingsFor: async (owners) => {
    const savings = await isaSavings(owners);
    if ('error' in savings) throw new Error(savings.error);
    return savings.total;
  },
  today: new Date(),
});

/** The change from the stored baseline, split when its inputs can be re-run. */
async function changeFrom(
  found: PlanVerdictBaseline,
  plan: PlanInput,
  figures: PlanVerdictFigures,
  deps: SplitDeps
): Promise<VerdictChange | null> {
  const previous = found.baseline;
  if (!previous) return null;
  const inputs = readStoredInputs(previous.inputs);
  let split: ReturnType<typeof wholePoundParts> | null = null;
  if (inputs) {
    try {
      split = wholePoundParts(
        await splitVerdictChange(
          { lowest: previous.verdict.lowest_money_gbp, inputs },
          found.flows ?? {},
          { plan, lowest: figures.lowest_money_gbp },
          deps
        )
      );
    } catch (err) {
      console.warn(
        'Retirement verdict change could not be split by cause',
        err
      );
    }
  }
  return {
    since: previous.recorded_at,
    previous: previous.verdict,
    current: figures,
    change_gbp:
      split?.total ??
      Math.round(figures.lowest_money_gbp - previous.verdict.lowest_money_gbp),
    parts_gbp: split?.parts ?? null,
  };
}

/** What a visit compared with and stored, for the digest's own lines (#12188). */
export type TrackedVisit = {
  /** Null on a first visit; undefined when the earlier one could not be read. */
  baseline: PlanVerdictSnapshot | null | undefined;
  snapshot: Parameters<typeof recordPlanVerdict>[1];
};

/** The stored form of a change; none when the amounts could not be compared. */
const changeRecord = (
  change: VerdictChange | null
): PlanVerdictChangeRecord | null =>
  change && change.change_gbp !== null
    ? {
        previous_recorded_at: change.since,
        change_gbp: change.change_gbp,
        parts_gbp: change.parts_gbp,
      }
    : null;

/**
 * Compare the saved plan's verdict with the last visit's, then store this
 * one. Returns the change to show, or null when there is no earlier verdict
 * (or no verdict at all). `onTracked` is told what was compared and stored.
 * Never rejects: a failure is logged and the visit just shows no change.
 */
export async function trackPlanVerdict(
  saved: SavedPlan,
  deps: SplitDeps = defaultDeps(),
  onTracked?: (visit: TrackedVisit) => void
): Promise<VerdictChange | null> {
  if (saved.kind !== 'ready' || !saved.plan) return null;
  const figures = verdictFigures(saved.plan, deps.today);
  if (!figures) return null;
  let change: VerdictChange | null = null;
  let baseline: TrackedVisit['baseline'];
  try {
    const found = await getPlanVerdictBaseline(saved.owner);
    baseline = found.baseline;
    change = await changeFrom(found, saved.plan, figures, deps);
  } catch (err) {
    console.warn('Earlier retirement verdict unavailable', err);
  }
  const snapshot = {
    verdict: figures,
    inputs: storedInputs(saved.plan, saved.requests),
    change: changeRecord(change),
  };
  try {
    await recordPlanVerdict(saved.owner, snapshot);
  } catch (err) {
    console.warn('Could not store the retirement verdict', err);
  }
  onTracked?.({ baseline, snapshot });
  return change;
}

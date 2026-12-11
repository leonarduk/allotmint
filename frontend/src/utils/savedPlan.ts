import {
  getPensionForecast,
  getPensionProfile,
  getPensionSettings,
  type PensionForecastResponse,
  type PensionForecastSettings,
} from '../api';
import type { OwnerSummary } from '../types';
import { resolveDrawdown, type Drawdown } from './drawdown';
import { humanizeForecastError } from './forecastErrors';
import {
  householdBudget,
  monthlyExpenses,
  retirementMonthlySpending,
  type Budget,
} from './expenses';
import { isaSavings, type IsaSavings } from './isaSavings';
import { planInputsHash } from './pensionForecastInputs';
import type { PortfolioLoader } from './portfolioLoader';
import {
  buildCashflow,
  lumpSumDependency,
  savingsOutlook,
  withoutLumpSums,
  type CashflowPerson,
  type CashflowRow,
  type LumpSumDependency,
  type SavingsOutlook,
} from './pensionCashflow';
import { monthlyContributions } from './pensionContributions';
import { DEFAULT_DEATH_AGE, DEFAULT_PENSION_METHOD } from './pensionDefaults';
import { FULL_NEW_STATE_PENSION_ANNUAL_GBP } from './ukPensionFigures';

/**
 * The saved Pension Forecast plan, assembled exactly as the page assembles it
 * (#12071), so a status shown elsewhere comes from the same calculation and
 * cannot disagree with the page's verdict.
 */

/** Assumed yearly growth for each "Investment growth" setting. */
export const CAREER_PATH_GROWTH_PCT = {
  steady: 3,
  balanced: 5,
  accelerated: 7,
} as const;

export type CareerPathId = keyof typeof CAREER_PATH_GROWTH_PCT;

/** The saved growth setting, or the page's default ("balanced"). */
export function careerPathId(saved?: string): CareerPathId {
  return saved !== undefined && Object.hasOwn(CAREER_PATH_GROWTH_PCT, saved)
    ? (saved as CareerPathId)
    : 'balanced';
}

export type ForecastRequest = Parameters<typeof getPensionForecast>[0];

/**
 * The plan owner's forecast request. `overrides` carry what the page's inputs
 * show while a field is being typed; without them the saved values (or the
 * page's defaults) are used, as the page itself shows them.
 */
export function ownForecastRequest(
  owner: string,
  settings: PensionForecastSettings,
  monthlySpending: number,
  overrides: {
    deathAge?: number;
    retirementAge?: number;
    statePensionAnnual?: number;
  } = {}
): ForecastRequest {
  const paid = monthlyContributions(settings);
  return {
    owner,
    deathAge: overrides.deathAge ?? settings.death_age ?? DEFAULT_DEATH_AGE,
    // Unset, the backend defaults it to the owner's State Pension age, which
    // is also what the page's field shows.
    retirementAge: overrides.retirementAge ?? settings.retirement_age,
    statePensionAnnual:
      overrides.statePensionAnnual ??
      settings.state_pension_annual ??
      FULL_NEW_STATE_PENSION_ANNUAL_GBP,
    // Employer money goes into the same pot, so it is part of the projection.
    contributionMonthly: paid.own + paid.employer,
    dbPensions: settings.db_pensions,
    desiredIncomeAnnual: monthlySpending * 12,
    investmentGrowthPct:
      CAREER_PATH_GROWTH_PCT[careerPathId(settings.career_path)],
  };
}

/**
 * The partner's forecast request: their own saved inputs, at the plan owner's
 * growth setting, as the page sends it.
 */
export function partnerForecastRequest(
  partner: string,
  saved: PensionForecastSettings,
  statePensionAge: number | undefined,
  growthPct: number
): ForecastRequest {
  const paid = monthlyContributions(saved);
  return {
    owner: partner,
    deathAge: saved.death_age ?? DEFAULT_DEATH_AGE,
    retirementAge: saved.retirement_age ?? statePensionAge,
    statePensionAnnual:
      saved.state_pension_annual ?? FULL_NEW_STATE_PENSION_ANNUAL_GBP,
    contributionMonthly: paid.own + paid.employer,
    dbPensions: saved.db_pensions,
    investmentGrowthPct: growthPct,
  };
}

/** One person in the household cashflow, from their forecast and saved inputs. */
export function cashflowPerson(
  id: string,
  name: string,
  forecast: PensionForecastResponse,
  saved: PensionForecastSettings
): CashflowPerson {
  return {
    owner: id,
    name,
    forecast,
    salaryGross: saved.current_salary_annual,
    contributionAnnual: monthlyContributions(saved).own * 12,
    pensionMethod: saved.pension_method ?? DEFAULT_PENSION_METHOD,
    lumpSums: saved.lump_sums,
    otherIncome: saved.other_income,
    dbPensions: saved.db_pensions,
    annuity: saved.annuity,
  };
}

/** The household's budget, spending and drawdown, from both people's settings. */
export function planBasis(
  settings: PensionForecastSettings,
  partnerSettings?: PensionForecastSettings
): { budget: Budget; monthlySpending: number; drawdown: Drawdown } {
  const budget = householdBudget(settings, partnerSettings);
  return {
    budget,
    monthlySpending: retirementMonthlySpending(
      budget,
      settings.monthly_spending
    ),
    // The strategy is the household's, saved on each person like the budget.
    drawdown: resolveDrawdown(settings.drawdown ?? partnerSettings?.drawdown),
  };
}

/** What the household cashflow is built from. */
export type PlanInput = {
  people: CashflowPerson[];
  targetAnnual: number;
  budget?: Budget;
  isas: IsaSavings;
  drawdown: Drawdown;
  /** Yearly growth of savings; omitted, they are held flat in today's money. */
  savingsGrowthPct?: number;
};

/**
 * Whether the page shows a household cashflow (and so a savings verdict) for
 * these results. Alone, it adds something once there is cash, a budget or a
 * pension pot whose drawdown and remaining balance need showing.
 */
export function planHasCashflow(
  settings: PensionForecastSettings,
  budget: Budget,
  isas: IsaSavings,
  people: CashflowPerson[]
): boolean {
  return (
    // Not a change: the page always showed it with a partner (#12071 review).
    people.length > 1 ||
    settings.current_salary_annual !== undefined ||
    monthlyExpenses(budget) !== undefined ||
    !('total' in isas) ||
    isas.total > 0 ||
    settings.lump_sums !== undefined ||
    // An empty list is no income, as the backend counts it.
    Boolean(settings.other_income?.length) ||
    settings.annuity !== undefined ||
    people.some((person) => person.forecast.projected_pot_gbp > 0)
  );
}

/**
 * The household cashflow rows, and the same rows without expected lump sums
 * when any are entered. The single place the page's table, the plan status and
 * the what-ifs build them from. `spendingFactor` and `retirementPotFactor` are
 * for a what-if only.
 */
export function planRows(
  plan: PlanInput,
  today: Date = new Date(),
  spendingFactor?: number,
  retirementPotFactor?: number
): { rows: CashflowRow[]; without: CashflowRow[] | null } {
  const start = 'total' in plan.isas ? plan.isas.total : 0;
  const run = (people: CashflowPerson[]) =>
    buildCashflow(
      people,
      plan.targetAnnual,
      today.getFullYear(),
      plan.budget,
      start,
      {
        today,
        drawdown: plan.drawdown,
        savingsGrowthPct: plan.savingsGrowthPct,
        spendingFactor,
        retirementPotFactor,
      }
    );
  return {
    rows: run(plan.people),
    without: plan.people.some((person) => person.lumpSums?.length)
      ? run(withoutLumpSums(plan.people))
      : null,
  };
}

/** The savings verdict for a plan: the outlook, and any lump-sum dependency. */
export type PlanVerdict = {
  rows: CashflowRow[];
  without: CashflowRow[] | null;
  outlook: SavingsOutlook | null;
  withoutOutlook: SavingsOutlook | null;
  reliance: LumpSumDependency | null;
};

export function planVerdict(plan: PlanInput, today?: Date): PlanVerdict {
  const { rows, without } = planRows(plan, today);
  return {
    rows,
    without,
    outlook: savingsOutlook(rows),
    withoutOutlook: without ? savingsOutlook(without) : null,
    reliance: without ? lumpSumDependency(plan.people, rows, without) : null,
  };
}

/** Whose saved plan it is, and the inputs saved for it. */
export type PlanParty = {
  owner: string;
  /** The saved partner planned with; '' when planning alone. */
  partner: string;
  settings: PensionForecastSettings;
  /** The partner's own saved inputs, when planning together. */
  partnerSettings?: PensionForecastSettings;
};

/** The saved plan, loaded and run as the page runs it on arrival. */
export type SavedPlan =
  | (PlanParty & {
      kind: 'ready';
      /** Null when the page would show no household cashflow for it. */
      plan: PlanInput | null;
      /** Each person's own forecast response, the owner first. */
      forecasts: PensionForecastResponse[];
      /** {@link planInputsHash} of the settings it was run with. */
      inputs: string;
      /**
       * The forecast request sent for each person, in the same order: a
       * what-if changes one input, and a later visit re-runs them (#12079).
       */
      requests: ForecastRequest[];
      /** What the dated timeline is drawn from, cashflow or not. */
      timeline: { people: CashflowPerson[]; budget?: Budget };
    })
  /** A contribution set as a share of a salary that is not entered. */
  | (PlanParty & { kind: 'needsSalary' })
  | {
      kind: 'error';
      owner: string;
      message: string;
      /** The inputs, when they loaded before the forecast failed (#12078). */
      party?: PlanParty;
    };

const message = (ex: unknown) =>
  ex instanceof Error ? ex.message : String(ex);

const ownerName = (owners: OwnerSummary[], id: string) =>
  owners.find((o) => o.owner === id)?.full_name?.trim() || id;

/** Whose saved inputs were read, before their forecasts are run. */
export type SavedInputs = { partner: string; inputs: string };
type Profile = Awaited<ReturnType<typeof getPensionProfile>> | null;

/** The forecast requests for the plan's people: the owner's, then any partner's. */
function planRequests(
  party: PlanParty,
  monthlySpending: number,
  ownProfile: Profile,
  partnerProfile: Profile
) {
  const { owner, partner, settings, partnerSettings } = party;
  const ownRequest = ownForecastRequest(owner, settings, monthlySpending, {
    retirementAge: settings.retirement_age ?? ownProfile?.state_pension_age,
  });
  const partnerRequest =
    partner && partnerSettings
      ? partnerForecastRequest(
          partner,
          partnerSettings,
          partnerProfile?.state_pension_age,
          CAREER_PATH_GROWTH_PCT[careerPathId(settings.career_path)]
        )
      : null;
  return { ownRequest, partnerRequest };
}

/** Run the forecast for a loaded party, as the page runs it. */
async function runSavedPlan(
  party: PlanParty,
  owners: OwnerSummary[],
  ownProfile: Profile,
  partnerProfile: Profile,
  { inputs, loadPortfolio }: { inputs: string; loadPortfolio?: PortfolioLoader }
): Promise<SavedPlan> {
  const { owner, partner, settings, partnerSettings } = party;
  const { budget, monthlySpending, drawdown } = planBasis(
    settings,
    partnerSettings
  );
  const { ownRequest, partnerRequest } = planRequests(
    party,
    monthlySpending,
    ownProfile,
    partnerProfile
  );
  const [own, partnerForecast, isas] = await Promise.all([
    getPensionForecast(ownRequest),
    partnerRequest
      ? getPensionForecast(partnerRequest).catch((ex: unknown) => {
          throw new Error(`${ownerName(owners, partner)}: ${message(ex)}`);
        })
      : null,
    isaSavings(partner ? [owner, partner] : [owner], loadPortfolio),
  ]);
  const people = [
    cashflowPerson(owner, ownerName(owners, owner), own, settings),
  ];
  const requests = [ownRequest];
  if (partnerForecast && partnerSettings && partnerRequest) {
    people.push(
      cashflowPerson(
        partner,
        ownerName(owners, partner),
        partnerForecast,
        partnerSettings
      )
    );
    requests.push(partnerRequest);
  }
  return {
    kind: 'ready',
    ...party,
    plan: planHasCashflow(settings, budget, isas, people)
      ? {
          people,
          budget,
          isas,
          targetAnnual: monthlySpending * 12,
          drawdown,
          savingsGrowthPct: settings.savings_growth_pct,
        }
      : null,
    forecasts: people.map((person) => person.forecast),
    inputs,
    // Built beside `people`, so each request lines up with its person.
    requests,
    timeline: { people, budget },
  };
}

/**
 * Load `owner`'s saved settings (and their saved partner's) and run the
 * forecast with them, as Pension Forecast does when it opens. Never throws.
 * `onInputs` is told what is about to be forecast (#12122).
 */
export async function loadSavedPlan(
  owner: string,
  owners: OwnerSummary[],
  {
    loadPortfolio,
    onInputs,
  }: {
    loadPortfolio?: PortfolioLoader;
    onInputs?: (saved: SavedInputs) => void;
  } = {}
): Promise<SavedPlan> {
  let settings: PensionForecastSettings = {};
  let party: PlanParty | undefined;
  try {
    settings = await getPensionSettings(owner);
    // Planning together needs a saved partner who still exists.
    const partner =
      settings.partner &&
      settings.partner !== owner &&
      owners.some((o) => o.owner === settings.partner)
        ? settings.partner
        : '';
    // Age facts only fill in a default retirement age; a failure leaves the
    // backend to default it, as the page does.
    const [ownProfile, partnerSettings, partnerProfile] = await Promise.all([
      getPensionProfile(owner).catch(() => null),
      partner ? getPensionSettings(partner) : undefined,
      partner ? getPensionProfile(partner).catch(() => null) : null,
    ]);
    party = { owner, partner, settings, partnerSettings };
    if (
      monthlyContributions(settings).needsSalary ||
      (partnerSettings && monthlyContributions(partnerSettings).needsSalary)
    ) {
      return { kind: 'needsSalary', ...party };
    }
    const inputs = planInputsHash(
      settings,
      partnerSettings && { owner: partner, settings: partnerSettings }
    );
    onInputs?.({ partner, inputs });
    return await runSavedPlan(party, owners, ownProfile, partnerProfile, {
      inputs,
      loadPortfolio,
    });
  } catch (ex) {
    // Worded as the page words a failed forecast.
    const status = (ex as { status?: unknown } | null)?.status;
    return {
      kind: 'error',
      owner,
      party,
      message: humanizeForecastError(message(ex), {
        deathAge: settings.death_age ?? DEFAULT_DEATH_AGE,
        retirementAge: settings.retirement_age ?? null,
        status: typeof status === 'number' ? status : undefined,
      }),
    };
  }
}

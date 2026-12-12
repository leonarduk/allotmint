import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  getOwners,
  getPensionForecast,
  getPensionProfile,
  type PensionForecastResponse,
  type PensionDrawdownSettings,
  type PensionForecastSettings,
  type PensionForecastYear,
  type PensionIncomeBreakdown,
  type PensionProfileResponse,
} from "../api";
import type { OwnerSummary } from "../types";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useRoute } from "../RouteContext";
import { useConfig } from "../ConfigContext";
import { rememberOwner, sanitizeOwners } from "../utils/owners";
import { useDefaultOwner } from "../hooks/useDefaultOwner";
import { formatProjectedMoney } from "../lib/savingsVerdictText";
import { ViewingOwner } from "../components/ViewingOwner";
import { usePensionSettings } from "../hooks/usePensionSettings";
import {
  PlanChangeLog,
  PlanLockSwitches,
  PlanSaveStatus,
} from "../components/PensionPlanHistory";
import { usePensionNumberFields } from "../hooks/usePensionNumberFields";
import { usePartnerProfile } from "../hooks/usePartnerProfile";
import { SliderControl } from "../components/SliderControl";
import FormSection from "../components/FormSection";
import { useFormSections } from "../hooks/useFormSections";
import { useLinkedContributionField } from "../hooks/useLinkedContributionField";
import { PLANNED_CONTRIBUTION_ID } from "../utils/planLinks";
import {
  budgetSectionSummary,
  drawdownSectionSummary,
  pensionsSectionSummary,
  personSectionSummary,
} from "../utils/pensionSectionSummaries";
import SavingsGrowthControl from "../components/SavingsGrowthControl";
import PartnerPensionFields from "../components/PartnerPensionFields";
import PersonCashFields from "../components/PersonCashFields";
import GlossaryTerm from "../components/GlossaryTerm";
import ContributionControl, { TaperWarning } from "../components/ContributionControl";
import PensionIncomeBreakdownTable from "../components/PensionIncomeBreakdownTable";
import PartTimeWhatIf from "../components/PartTimeWhatIf";
import SurvivorWhatIf from "../components/SurvivorWhatIf";
import PensionContributionGapNote from "../components/PensionContributionGapNote";
import PensionLoadError from "../components/PensionLoadError";
import ContributionStartField from "../components/ContributionStartField";
import { monthlyContributions } from "../utils/pensionContributions";
import { forecastInputsKey, planInputsHash } from "../utils/pensionForecastInputs";
import {
  householdBudget,
  monthlyExpenses,
  retirementMonthlySpending,
  type Budget,
} from "../utils/expenses";
import HouseholdBudget from "../components/HouseholdBudget";
import DrawdownStrategy from "../components/DrawdownStrategy";
import { resolveDrawdown } from "../utils/drawdown";
import { isaSavings, type IsaSavings } from "../utils/isaSavings";
import { readLastPlan, writeLastPlan } from "../utils/lastPlanStore";
import { createPortfolioLoader } from "../utils/portfolioLoader";
import HouseholdSavingsSnapshot from "../components/HouseholdSavingsSnapshot";
import { usePortfolioAccounts } from "../hooks/usePortfolioAccounts";
import { personSnapshot } from "../utils/householdSnapshot";
import CombinedPensionCashflow from "../components/CombinedPensionCashflow";
import RetirementAgeComparison from "../components/RetirementAgeComparison";
import PlanHeadroom from "../components/PlanHeadroom";
import RetirementTimeline, {
  RETIREMENT_TIMELINE_ID,
} from "../components/RetirementTimeline";
import {
  retirementDate,
  savingsOutlook,
  type CashflowPerson,
} from "../utils/pensionCashflow";
import { netRetirementIncome } from "../utils/pensionPots";
import {
  CAREER_PATH_GROWTH_PCT,
  cashflowPerson as savedCashflowPerson,
  ownForecastRequest,
  partnerForecastRequest,
  planHasCashflow,
  planRows,
} from "../utils/savedPlan";
import { DEFAULT_DEATH_AGE } from "../utils/pensionDefaults";
import {
  accountTypeLabel,
  findDisplayName,
  pensionAccountKind,
} from "../utils/accountTypes";
import { humanizeForecastError } from "../utils/forecastErrors";
import RetirementReadinessCard from "../components/RetirementReadinessCard";
import ForecastIncomeChart from "../components/ForecastIncomeChart";
import {
  PlanStatusView,
  type PlanStatusState,
} from "../components/PlanStatusCard";
import { usePlanGaps } from "../hooks/usePlanGaps";
import { planPeople } from "../hooks/useSavedPlanStatus";
import { ageInWholeYears } from "../utils/age";
import {
  FULL_NEW_STATE_PENSION_ANNUAL_GBP,
  FULL_NEW_STATE_PENSION_WEEKLY_GBP,
  LIVING_STANDARDS,
  PENSION_ANNUAL_ALLOWANCE_GBP,
  PENSION_MONTHLY_ALLOWANCE_GBP,
  RETIREMENT_LIVING_STANDARDS_ANNUAL_GBP,
  UK_PENSION_FIGURES_TAX_YEAR,
  livingStandardMonthly,
  type Household,
} from "../utils/ukPensionFigures";
import { AccountLink } from "../components/AccountLink";
import { joinNodes, withNode } from "../utils/accountSentences";
import TaxRulesWarning from "../components/TaxRulesWarning";
import { isModeEnabled } from "../routes/registry";
import OfficialServicesCard from "../components/OfficialServicesCard";
import { OFFICIAL_GUIDANCE_URLS } from "../utils/officialGuidance";

export default function PensionForecast() {
  const [owners, setOwners] = useState<OwnerSummary[]>([]);
  const [ownersLoaded, setOwnersLoaded] = useState(false);
  const [ownersError, setOwnersError] = useState<string | null>(null);
  const [ownersAttempt, setOwnersAttempt] = useState(0);
  const { selectedOwner, setSelectedOwner } = useRoute();
  const [owner, setOwner] = useState("");
  const ownPlan = usePensionSettings(owner);
  const {
    settings,
    update,
    error: settingsError,
    loading: ownSettingsLoading,
    readOnly,
    savedVersion,
    reload: reloadSettings,
  } = ownPlan;
  // Planning together is optional: it needs a saved partner who still exists.
  const partner =
    settings.partner !== owner &&
    owners.some((o) => o.owner === settings.partner)
      ? (settings.partner as string)
      : "";
  const partnerPlan = usePensionSettings(partner);
  const partnerProfile = usePartnerProfile(partner);
  // A forecast run before the saved inputs arrive would silently use defaults.
  // Nor should a partner whose saved inputs cannot be read.
  // A percentage with no salary would forecast no contribution at all.
  const needsSalary =
    monthlyContributions(settings).needsSalary ||
    (!!partner && monthlyContributions(partnerPlan.settings).needsSalary);
  const forecastBlocked =
    needsSalary ||
    ownSettingsLoading ||
    settingsError?.kind === "load" ||
    partnerPlan.loading ||
    partnerPlan.error?.kind === "load";
  const formRef = useRef<HTMLFormElement>(null);
  // On a phone the form folds into sections; a missing salary opens its own.
  const sections = useFormSections(
    monthlyContributions(settings).needsSalary
      ? "pensions"
      : needsSalary
        ? "partner"
        : null,
  );
  const { show } = sections;
  const showOwnSection = useCallback(() => show("you"), [show]);
  useLinkedContributionField(owner, ownSettingsLoading, showOwnSection);
  const autoRan = useRef(false);
  const [combined, setCombined] = useState<{
    people: CashflowPerson[];
    targetAnnual: number;
    budget?: Budget;
    isas: IsaSavings;
  } | null>(null);
  // The plan behind the results, for the dated timeline below them (#12081).
  const [timelinePlan, setTimelinePlan] = useState<{
    people: CashflowPerson[];
    budget: Budget;
  } | null>(null);
  // Age facts loaded per owner before any forecast runs, so the form can show
  // "age now" and default the retirement age to the owner's state pension age.
  const [profile, setProfile] = useState<PensionProfileResponse | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const numberFields = usePensionNumberFields(owner, settings, update);
  const deathAgeText = numberFields.text("death_age", DEFAULT_DEATH_AGE);
  const deathAge = Number(deathAgeText);
  // Defaults to the full new State Pension -- a known, published figure --
  // rather than £0, which silently left the largest retirement income source
  // most people have out of the forecast. Users with fewer than 35 qualifying
  // NI years can overwrite it with their own gov.uk forecast.
  const statePension = numberFields.text(
    "state_pension_annual",
    FULL_NEW_STATE_PENSION_ANNUAL_GBP,
  );
  const plannedRetirementAge = numberFields.text(
    "retirement_age",
    profile?.state_pension_age,
  );
  const household: Household =
    settings.household ?? (partner ? "couple" : "single");
  const budget = householdBudget(
    settings,
    partner ? partnerPlan.settings : undefined,
  );
  const updateBudget = (patch: Budget) => {
    const next = { ...budget, ...patch };
    update(next);
    if (partner) partnerPlan.update(next);
  };
  // The strategy is the household's, saved on each person like the budget.
  const savedDrawdown =
    settings.drawdown ?? (partner ? partnerPlan.settings.drawdown : undefined);
  const drawdown = resolveDrawdown(savedDrawdown);
  const updateDrawdown = (next: PensionDrawdownSettings) => {
    update({ drawdown: next });
    if (partner) partnerPlan.update({ drawdown: next });
  };
  const contributions = monthlyContributions(settings);
  const monthlySavings = contributions.own;
  const monthlySpending = retirementMonthlySpending(
    budget,
    settings.monthly_spending,
  );
  const itemisedBudget = Boolean(budget.expense_items?.length);
  // The slider works in whole pounds; budget lines are shown to the penny, as
  // the runway and the cashflow notes show them (#12013).
  const linesMonthly = itemisedBudget ? monthlyExpenses(budget) : undefined;
  // Shown while the slider shows the budget rather than a saved figure, so the
  // number on it does not look like something the page invented. A budget kept
  // as line items always sets spending, so there is no saved figure to explain.
  const spendingFromBudget =
    !itemisedBudget && settings.monthly_spending === undefined
      ? monthlyExpenses(budget) || undefined
      : undefined;
  const employerContributionMonthly = contributions.employer;
  const setMonthlySpending = (value: number) =>
    update({ monthly_spending: value });
  const [data, setData] = useState<PensionForecastYear[]>([]);
  const [projectedPot, setProjectedPot] = useState<number | null>(null);
  const [pensionPot, setPensionPot] = useState<number | null>(null);
  // Portfolio figures show in the snapshot before any forecast runs (#7211);
  // information only, they never feed the forecast.
  // One portfolio request per owner for this view, shared with the savings
  // total and the data checks (#12122).
  const [loadPortfolio] = useState(createPortfolioLoader);
  const ownerPortfolio = usePortfolioAccounts(owner, loadPortfolio);
  const partnerPortfolio = usePortfolioAccounts(partner, loadPortfolio);
  const [currentAge, setCurrentAge] = useState<number | null>(null);
  const [retirementAge, setRetirementAge] = useState<number | null>(null);
  const [dob, setDob] = useState<string | null>(null);
  // The runway divides by this year's budget; lines start and end before
  // retirement, so show what the first retired year costs (#11911, #12013).
  const retirementSpendingNote = (() => {
    if (!budget.expense_items?.length) return undefined;
    if (!dob || retirementAge === null) return undefined;
    // The cashflow table's first retired row (#11956): the retirement birthday
    // year, or this year if that has passed, as buildCashflow starts there.
    const year = Math.max(
      new Date().getFullYear(),
      retirementDate(dob, retirementAge).getFullYear(),
    );
    const monthly = monthlyExpenses(budget, year);
    return monthly === undefined ? undefined : { monthly, year };
  })();
  const [forecastStatePensionAge, setForecastStatePensionAge] = useState<
    number | null
  >(null);
  const [earliestRetirementAge, setEarliestRetirementAge] =
    useState<number | null>(null);
  const [retirementIncomeBreakdown, setRetirementIncomeBreakdown] =
    useState<PensionIncomeBreakdown | null>(null);
  const [retirementIncomeTotal, setRetirementIncomeTotal] = useState<
    number | null
  >(null);
  // Non-empty when the owner has pension records the forecast does not read.
  const [unreadPensionRecords, setUnreadPensionRecords] = useState<string[]>([]);
  const [desiredIncomeUsed, setDesiredIncomeUsed] = useState<number | null>(
    null,
  );
  const [err, setErr] = useState<string | null>(null);
  // What the plan status's data checks look at: the run on show (#12071).
  const [statusBase, setStatusBase] =
    useState<Parameters<typeof usePlanGaps>[0]>(null);
  const planGaps = usePlanGaps(statusBase, 0, loadPortfolio);
  // A run in progress, and whether any has started: the page only runs by
  // itself once, so after an owner change the status waits for Forecast.
  const [submitting, setSubmitting] = useState(false);
  const [hasRun, setHasRun] = useState(false);
  // The inputs behind the results on show, to mark them once something changes.
  const [forecastKey, setForecastKey] = useState<string | null>(null);
  const inputsKey = forecastInputsKey(
    { owner, settings },
    partner ? { owner: partner, settings: partnerPlan.settings } : undefined,
  );
  const stale = forecastKey !== null && forecastKey !== inputsKey;
  // The last result for these saved inputs, shown with its time until the
  // fresh one arrives (#12122). None until the inputs have been read.
  const savedInputs =
    owner && !forecastBlocked && settingsError?.kind !== "load"
      ? planInputsHash(
          settings,
          partner
            ? { owner: partner, settings: partnerPlan.settings }
            : undefined,
        )
      : null;
  const lastPlan = useMemo(
    () => (savedInputs ? readLastPlan(owner, savedInputs) : null),
    [owner, savedInputs],
  );
  const peopleKey = `${owner}+${partner}`;
  const peopleRef = useRef(peopleKey);
  peopleRef.current = peopleKey;
  // Results never carry over to a different owner or partner.
  useEffect(() => {
    setForecastKey(null);
    setCombined(null);
    setTimelinePlan(null);
    setData([]);
    setProjectedPot(null);
    setPensionPot(null);
    setCurrentAge(null);
    setRetirementAge(null);
    setDob(null);
    setForecastStatePensionAge(null);
    setEarliestRetirementAge(null);
    setRetirementIncomeBreakdown(null);
    setRetirementIncomeTotal(null);
    setUnreadPensionRecords([]);
    setDesiredIncomeUsed(null);
    setErr(null);
    setStatusBase(null);
  }, [peopleKey]);
  const { t } = useTranslation();
  const { relativeViewEnabled, tabs, disabledTabs } = useConfig();

  const currencyFormatter = useMemo(
    () =>
      new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: "GBP",
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
    [],
  );

  const wholePoundFormatter = useMemo(
    () =>
      new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: "GBP",
        maximumFractionDigits: 0,
      }),
    [],
  );

  // The snapshot shows no defaults or "no accounts" until the owner list and
  // the saved settings have both arrived (#11916).
  const snapshotLoading =
    !ownersLoaded || (owners.length > 0 && !owner) || ownSettingsLoading;
  const loadingText = t("pensionForecast.snapshot.loading");
  const contributionsLoading = snapshotLoading || partnerPlan.loading;
  // Marked on the cards so a page default is never read as a saved figure.
  const usesDefault = (side: "own" | "employer") =>
    [settings, ...(partner ? [partnerPlan.settings] : [])].some((saved) => {
      if (side === "own") {
        return saved.savings_basis === "percent"
          ? saved.savings_percent === undefined
          : saved.monthly_savings === undefined;
      }
      return saved.employer_basis === "percent"
        ? saved.employer_percent === undefined
        : saved.employer_contribution_monthly === undefined;
    });
  const defaultNote = (side: "own" | "employer") =>
    !contributionsLoading && usesDefault(side)
      ? t("pensionForecast.header.defaultFigure")
      : undefined;

  const totalMonthlyContribution = monthlySavings + employerContributionMonthly;
  // The snapshot's contributions cover the same people as its pot (#11910).
  const partnerContributions = partner
    ? monthlyContributions(partnerPlan.settings)
    : null;
  const snapshotOwn = monthlySavings + (partnerContributions?.own ?? 0);
  const snapshotEmployer =
    employerContributionMonthly + (partnerContributions?.employer ?? 0);
  const snapshotTotal = snapshotOwn + snapshotEmployer;

  useEffect(() => {
    setOwnersLoaded(false);
    setOwnersError(null);
    getOwners()
      .then((os) => {
        setOwners(sanitizeOwners(os));
      })
      .catch((ex: unknown) => {
        console.warn("Could not load owners for the pension forecast", ex);
        setOwners([]);
        setOwnersError(ex instanceof Error ? ex.message : String(ex));
      })
      .finally(() => setOwnersLoaded(true));
  }, [ownersAttempt]);

  // Route owner wins, else the signed-in user's owner, else owners[0] (#10753).
  const defaultOwner = useDefaultOwner(owners, selectedOwner);
  useEffect(() => {
    if (!defaultOwner) return;
    setOwner(defaultOwner);
    if (defaultOwner !== selectedOwner) setSelectedOwner(defaultOwner);
  }, [defaultOwner, selectedOwner, setSelectedOwner]);

  // Show the saved plan's result on arrival rather than only after a click
  // (#11869). It runs once, and only when the saved inputs are ready.
  useEffect(() => {
    if (autoRan.current || !owner || forecastBlocked) return;
    autoRan.current = true;
    formRef.current?.requestSubmit();
  }, [owner, forecastBlocked]);

  useEffect(() => {
    setProfile(null);
    setProfileError(null);
    if (!owner) return;
    let cancelled = false;
    Promise.resolve()
      .then(() => getPensionProfile(owner))
      .then((p) => {
        if (cancelled || !p) return;
        setProfile(p);
      })
      .catch((ex: any) => {
        if (cancelled) return;
        // A 400 means no usable dob on file: the form still works, the
        // backend defaults the retirement age itself and reports the dob
        // problem on Forecast. Anything else (outage, auth) is surfaced
        // rather than passed off as a missing dob.
        if (ex?.status === 400) return;
        setProfileError(ex instanceof Error ? ex.message : String(ex));
      });
    return () => {
      cancelled = true;
    };
  }, [owner]);

  const careerPathOptions = [
    {
      id: "steady",
      label: t("pensionForecast.careerPath.steady.label", "Cautious"),
      helper: t("pensionForecast.careerPath.steady.helper", "Lower assumed annual growth"),
      investmentGrowthPct: CAREER_PATH_GROWTH_PCT.steady,
    },
    {
      id: "balanced",
      label: t("pensionForecast.careerPath.balanced.label", "Balanced"),
      helper: t("pensionForecast.careerPath.balanced.helper", "Moderate assumed annual growth"),
      investmentGrowthPct: CAREER_PATH_GROWTH_PCT.balanced,
    },
    {
      id: "accelerated",
      label: t("pensionForecast.careerPath.accelerated.label", "Higher risk"),
      helper: t(
        "pensionForecast.careerPath.accelerated.helper",
        "Higher assumed annual growth, with more risk",
      ),
      investmentGrowthPct: CAREER_PATH_GROWTH_PCT.accelerated,
    },
  ] as const;

  const savedCareerPathIndex = careerPathOptions.findIndex(
    (option) => option.id === settings.career_path,
  );
  const careerPathIndex = savedCareerPathIndex < 0 ? 1 : savedCareerPathIndex;
  const selectedCareerPath = careerPathOptions[careerPathIndex];
  // The options run from the lowest growth rate to the highest, so the one
  // before is one step lower (the "lower growth" what-if relies on this).
  const lowerCareerPath =
    careerPathIndex > 0 ? careerPathOptions[careerPathIndex - 1] : undefined;

  const handleSelectOwner = (value: string) => {
    rememberOwner(owners, value);
    setOwner(value);
    setSelectedOwner(value);
  };

  const ownerName = (id: string) =>
    owners.find((o) => o.owner === id)?.full_name?.trim() || id;

  // What the plan status's data checks look at for a run (#12071), the
  // setup inputs included (#12078); a failed run has no forecasts.
  const statusBaseFor = (
    forecasts: Pick<PensionForecastResponse, "unread_pension_records">[],
  ) => ({
    owner,
    settings,
    partnerSettings: partner ? partnerPlan.settings : undefined,
    people: planPeople([owner, partner], owners),
    forecasts,
  });

  // Every account of everyone being planned for is listed, split by whether the
  // backend's pot would include it, so the page never claims an account is used
  // when it is not (#7211). A defined benefit scheme is an income promise, not
  // pot money, so it is listed as left out (#11572).
  const accountDetails = (partner ? [owner, partner] : [owner]).flatMap((id) => {
    const summary = owners.find((o) => o.owner === id);
    return (summary?.accounts ?? []).map((accountType) => {
      const label =
        findDisplayName(summary?.account_labels, accountType) ??
        accountTypeLabel(accountType);
      return {
        key: `${id}:${accountType}`,
        kind: pensionAccountKind(accountType),
        link: (
          <AccountLink owner={id} account={accountType}>
            {partner ? `${ownerName(id)}: ${label}` : label}
          </AccountLink>
        ),
      };
    });
  });
  const includedAccounts = accountDetails.filter(
    (account) => account.kind === "defined-contribution",
  );
  const definedBenefitAccounts = accountDetails.filter(
    (account) => account.kind === "defined-benefit",
  );
  const otherAccounts = accountDetails.filter(
    (account) => account.kind === "other",
  );

  const plans = [
    { id: owner, plan: ownPlan },
    { id: partner, plan: partnerPlan },
  ]
    .filter(({ id }) => id)
    .map(({ id, plan }) => ({ name: ownerName(id), plan }));
  // A shared budget is written to both people, so either lock holds the form.
  const planLocked = ownPlan.locked || partnerPlan.locked;

  const shownSettingsError =
    settingsError ??
    (partnerPlan.error && {
      ...partnerPlan.error,
      message: `${ownerName(partner)}: ${partnerPlan.error.message}`,
    });

  // The forecast's own response (`pensionPot`) always wins once it exists;
  // until then, fall back to the portfolio-derived figure (#7211).
  const people = [owner, partner].filter(Boolean).map((id) => {
    const { accounts, failed } =
      id === owner ? ownerPortfolio : partnerPortfolio;
    const snapshot = accounts ? personSnapshot(accounts) : null;
    const portfolioPot = snapshot?.pensionLines.length
      ? snapshot.pensionTotal
      : null;
    const forecastPot =
      id === owner
        ? pensionPot
        : (combined?.people.find((p) => p.owner === id)?.forecast.pension_pot_gbp ??
          null);
    return {
      id,
      name: ownerName(id),
      snapshot,
      failed,
      forecastPot,
      pensionTotal: forecastPot ?? portfolioPot,
    };
  });
  // A household figure is only shown once every person's portfolio is in.
  const allLoaded = people.every((person) => person.snapshot);
  const pots = people.flatMap((person) => person.pensionTotal ?? []);
  const displayedPensionPot =
    pots.length > 0 && (!partner || allLoaded)
      ? pots.reduce((sum, pot) => sum + pot, 0)
      : null;
  const savingsTotal = people.reduce(
    (sum, person) => sum + (person.snapshot?.savingsTotal ?? 0),
    0,
  );
  const names = people.map((person) => person.name).join(" + ");
  const priceAccounts = [
    ...(ownerPortfolio.accounts ?? []),
    ...(partner ? (partnerPortfolio.accounts ?? []) : []),
  ];
  // An account with no pound value leaves every total short, so say so.
  const partial = people.some((person) => person.snapshot?.unvalued.length);
  const markPartial = (label: string) =>
    partial ? t("pensionForecast.snapshot.partialLabel", { label }) : label;

  const displayedDob = dob ?? profile?.dob ?? null;
  // Displayed ages come from the DOB only: the API's fractional age
  // (days / 365.25) can't be rounded or floored into the right whole number
  // reliably, so there is deliberately no fallback to it.
  const displayedWholeAge = ageInWholeYears(displayedDob);
  const forecastWholeAge = ageInWholeYears(dob);
  const displayedStatePensionAge =
    forecastStatePensionAge ?? profile?.state_pension_age ?? null;
  // The pot cannot normally be drawn before this age, but retiring earlier is
  // allowed: that stretch is bridged from savings, so the field's helper says
  // the pension starts at this age rather than forbidding it (#11608).
  const pensionAccessAge = profile?.pension_access_age ?? null;
  const retirementAgeFloor = displayedWholeAge ?? 40;
  // Built by the same helpers as the plan status, so the two agree (#12071).
  const fetchPartnerForecast = (
    investmentGrowthPct: number = selectedCareerPath.investmentGrowthPct,
    // A what-if can ask for a longer plan, never a shorter one.
    planAtLeast = 0,
  ) => {
    const request = partnerForecastRequest(
      partner,
      partnerPlan.settings,
      // The default the partner's field shows, as for the owner's own.
      partnerProfile?.state_pension_age,
      investmentGrowthPct,
    );
    return getPensionForecast({
      ...request,
      deathAge: Math.max(request.deathAge, planAtLeast),
    }).catch((ex: unknown) => {
      // Say whose forecast failed; the two share one error line.
      const message = ex instanceof Error ? ex.message : String(ex);
      throw new Error(`${ownerName(partner)}: ${message}`);
    });
  };

  const cashflowPerson = (
    id: string,
    forecast: PensionForecastResponse,
    saved: PensionForecastSettings,
  ): CashflowPerson => savedCashflowPerson(id, ownerName(id), forecast, saved);

  // The owner's forecast for the inputs on screen. A given age, growth rate or
  // longer plan only changes what is asked for: the comparison never saves it
  // (#11871, #12121).
  const requestOwnForecast = (
    age?: number,
    investmentGrowthPct: number = selectedCareerPath.investmentGrowthPct,
    planAtLeast = 0,
  ) =>
    getPensionForecast({
      ...ownForecastRequest(owner, settings, monthlySpending, {
        deathAge: Math.max(deathAge, planAtLeast),
        retirementAge:
          age ??
          (plannedRetirementAge ? Number(plannedRetirementAge) : undefined),
      }),
      // What the field shows, so an emptied field is left to the backend.
      statePensionAnnual: statePension ? parseFloat(statePension) : undefined,
      // The saved growth choice, unless a what-if asks for another.
      investmentGrowthPct,
    });

  // Everyone's forecast at another growth rate or with a longer plan, for a
  // what-if. The change is the household's, so a partner's moves too.
  const peopleWith = async (pct: number, planAtLeast = 0) => {
    const [own, other] = await Promise.all([
      requestOwnForecast(undefined, pct, planAtLeast),
      partner ? fetchPartnerForecast(pct, planAtLeast) : null,
    ]);
    const household = [cashflowPerson(owner, own, settings)];
    if (other) {
      household.push(cashflowPerson(partner, other, partnerPlan.settings));
    }
    return household;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (forecastBlocked) return;
    setHasRun(true);
    setSubmitting(true);
    try {
      const own = requestOwnForecast();
      const [res, partnerRes, isas] = await Promise.all([
        own,
        partner ? fetchPartnerForecast() : null,
        isaSavings(partner ? [owner, partner] : [owner], loadPortfolio),
      ]);
      // The owner or partner changed while waiting; these are someone else's.
      if (peopleRef.current !== peopleKey) return;
      const forecasts = [cashflowPerson(owner, res, settings)];
      if (partnerRes) {
        forecasts.push(
          cashflowPerson(partner, partnerRes, partnerPlan.settings),
        );
      }
      const result = planHasCashflow(settings, budget, isas, forecasts)
        ? {
            people: forecasts,
            budget,
            isas,
            targetAnnual: monthlySpending * 12,
          }
        : null;
      setCombined(result);
      setTimelinePlan({ people: forecasts, budget });
      setData(res.forecast);
      setProjectedPot(res.projected_pot_gbp);
      setPensionPot(res.pension_pot_gbp);
      setCurrentAge(res.current_age);
      setRetirementAge(res.retirement_age);
      setDob(res.dob || null);
      setForecastStatePensionAge(res.state_pension_age ?? null);
      setEarliestRetirementAge(res.earliest_retirement_age);
      setRetirementIncomeBreakdown(res.retirement_income_breakdown ?? null);
      setRetirementIncomeTotal(res.retirement_income_total_annual ?? null);
      setUnreadPensionRecords(res.unread_pension_records ?? []);
      setDesiredIncomeUsed(
        res.desired_income_annual !== undefined
          ? res.desired_income_annual
          : null,
      );
      setForecastKey(inputsKey);
      const base = statusBaseFor(forecasts.map((person) => person.forecast));
      setStatusBase(base);
      if (savedInputs) {
        writeLastPlan(owner, savedInputs, {
          settings,
          people: base.people,
          plan: result && {
            ...result,
            drawdown,
            savingsGrowthPct: settings.savings_growth_pct,
          },
          computedAt: Date.now(),
        });
      }
      setErr(null);
    } catch (ex: any) {
      if (peopleRef.current !== peopleKey) return;
      const rawMessage = ex instanceof Error ? ex.message : String(ex);
      const status =
        typeof ex?.status === "number" ? (ex.status as number) : undefined;
      // An age the backend rejects: open the section that holds it.
      if (/death_age|retirement_age/.test(rawMessage)) {
        const theirs =
          partner && rawMessage.startsWith(`${ownerName(partner)}: `);
        sections.show(theirs ? "partner" : "you");
      }
      setErr(
        humanizeForecastError(rawMessage, {
          deathAge,
          retirementAge: plannedRetirementAge
            ? Number(plannedRetirementAge)
            : retirementAge,
          status,
        }),
      );
      setData([]);
      setCombined(null);
      setTimelinePlan(null);
      setEarliestRetirementAge(null);
      setRetirementIncomeBreakdown(null);
      setRetirementIncomeTotal(null);
      setUnreadPensionRecords([]);
      setDesiredIncomeUsed(null);
      // Still lists what is missing, such as the date of birth it needs.
      setStatusBase(statusBaseFor([]));
    } finally {
      setSubmitting(false);
    }
  };

  // The plan status at the top shows the run below it, so the two agree. Until
  // there is a run, it shows the stored one, or says what it is waiting for.
  const awaitingRun = forecastKey === null || !statusBase;
  const planStatus: PlanStatusState =
    lastPlan && !needsSalary && (err || awaitingRun)
      ? {
          kind: "ready",
          settings: lastPlan.settings,
          plan: lastPlan.plan,
          people: lastPlan.people,
          asOf: {
            at: lastPlan.computedAt,
            refreshing: !err && (submitting || !hasRun),
            error: err ?? undefined,
          },
        }
      : err
        ? { kind: "error", message: err }
        : needsSalary
          ? { kind: "needsSalary" }
          : awaitingRun
            ? hasRun && !submitting
              ? { kind: "notRun" }
              : {
                  kind: "loading",
                  waitingFor:
                    owner && !ownSettingsLoading
                      ? [owner, partner].filter(Boolean).map(ownerName)
                      : undefined,
                }
            : {
                kind: "ready",
                settings: statusBase.settings,
                plan: combined
                  ? {
                      ...combined,
                      drawdown,
                      savingsGrowthPct: settings.savings_growth_pct,
                    }
                  : null,
                people: statusBase.people,
              };

  const totalAnnualIncomeFormatted =
    retirementIncomeTotal != null
      ? formatProjectedMoney(retirementIncomeTotal)
      : null;
  const totalMonthlyIncomeFormatted =
    retirementIncomeTotal != null
      ? formatProjectedMoney(retirementIncomeTotal / 12)
      : null;

  // Spending is after tax, so income is compared after tax too (#11564).
  // The pot caps the draw here, as it does in the cashflow table.
  const netIncomeTotal = retirementIncomeBreakdown
    ? netRetirementIncome(retirementIncomeBreakdown, projectedPot ?? undefined)
    : retirementIncomeTotal;

  // The cashflow runs to the last forecast year of anyone in the plan, and each
  // forecast stops at that person's own "Plan until age" (#11913).
  let planEnd: {
    year: number;
    name: string;
    age: number;
    birthYear: number;
  } | null = null;
  for (const person of combined?.people ?? []) {
    const birthYear = Number(person.forecast.dob?.slice(0, 4));
    const rows = person.forecast.forecast;
    if (!Number.isFinite(birthYear) || birthYear <= 0 || rows.length === 0) {
      continue;
    }
    const age = Math.max(...rows.map((row) => row.age));
    // The forecast covers each age before "Plan until age", so the last row is
    // the year before it. A tie goes to the earlier-born person.
    const year = birthYear + age;
    if (
      planEnd === null ||
      year > planEnd.year ||
      (year === planEnd.year && birthYear < planEnd.birthYear)
    ) {
      planEnd = { year, name: person.name, age, birthYear };
    }
  }

  // The household cashflow solves its own earliest age beside its verdict
  // (#12120), so the pot-only one is left out wherever that verdict is shown.
  const cashflowAnswers =
    combined !== null &&
    savingsOutlook(
      planRows({
        ...combined,
        drawdown,
        savingsGrowthPct: settings.savings_growth_pct,
      }).rows,
    ) !== null;
  const bannerAge = cashflowAnswers ? null : earliestRetirementAge;

  let banner:
    | { variant: "success" | "warning" | "info"; message: string }
    | null = null;
  if (desiredIncomeUsed != null && netIncomeTotal != null) {
    if (netIncomeTotal >= desiredIncomeUsed) {
      banner = {
        variant: "success",
        message:
          bannerAge != null
            ? t("pensionForecast.prediction.onTrackWithAge", {
                total: formatProjectedMoney(netIncomeTotal),
                desired: formatProjectedMoney(desiredIncomeUsed),
                age: bannerAge,
              })
            : t("pensionForecast.prediction.onTrack", {
                total: formatProjectedMoney(netIncomeTotal),
                desired: formatProjectedMoney(desiredIncomeUsed),
              }),
      };
    } else {
      const shortfallAnnual = desiredIncomeUsed - netIncomeTotal;
      banner = {
        variant: "warning",
        message:
          bannerAge != null
            ? t("pensionForecast.prediction.shortfallWithAge", {
                desired: formatProjectedMoney(desiredIncomeUsed),
                shortfallAnnual: formatProjectedMoney(shortfallAnnual),
                shortfallMonthly: formatProjectedMoney(shortfallAnnual / 12),
                age: bannerAge,
              })
            : t("pensionForecast.prediction.shortfall", {
                desired: formatProjectedMoney(desiredIncomeUsed),
                shortfallAnnual: formatProjectedMoney(shortfallAnnual),
                shortfallMonthly: formatProjectedMoney(shortfallAnnual / 12),
              }),
      };
    }
  } else if (bannerAge != null) {
    banner = {
      variant: "info",
      message: t("pensionForecast.prediction.earliest", {
        age: bannerAge,
      }),
    };
  }

  const bannerClassName = banner
    ? {
        success: "border-green-300 bg-green-50 text-green-900",
        warning: "border-yellow-300 bg-yellow-50 text-yellow-900",
        info: "border-blue-300 bg-blue-50 text-blue-900",
      }[banner.variant]
    : "";

  // Section summaries are left blank rather than showing defaults while the
  // saved figures are still on their way.
  const summarise = (text: () => string) =>
    snapshotLoading ? loadingText : text();
  const wholePounds = (value: number) => wholePoundFormatter.format(value);

  // Every input and result on this page is a £ amount, so relative view
  // replaces the forecast with a notice rather than leaking it (#10022).
  if (relativeViewEnabled) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl md:text-4xl">
          {t("pensionForecast.title", "Pension Forecast")}
        </h1>
        <p role="status" data-testid="pension-relative-view-notice">
          {t("pensionForecast.relativeViewNotice")}
        </p>
      </div>
    );
  }

  // Page defaults would read as saved figures, so nothing is shown until the
  // owner list and everyone's saved inputs have been read (#12124).
  const partnerLoadError =
    partnerPlan.error?.kind === "load" ? partnerPlan.error.message : null;
  const loadError =
    ownersError ??
    (settingsError?.kind === "load" ? settingsError.message : null) ??
    (partnerLoadError === null
      ? null
      : `${ownerName(partner)}: ${partnerLoadError}`);
  if (loadError !== null) {
    return (
      <PensionLoadError
        detail={loadError}
        onRetry={() => {
          if (ownersError !== null) setOwnersAttempt((n) => n + 1);
          if (settingsError?.kind === "load") reloadSettings();
          if (partnerLoadError !== null) partnerPlan.reload();
        }}
        owners={owners}
        owner={owner}
        onSelectOwner={handleSelectOwner}
        // A partner who cannot be read must not lock the owner out.
        onPlanAlone={
          partnerLoadError !== null
            ? () => update({ partner: undefined })
            : undefined
        }
      />
    );
  }

  return (
    <form ref={formRef} onSubmit={handleSubmit} className="space-y-6">
      <h1 className="text-2xl md:text-4xl">
        {t("pensionForecast.title", "Pension Forecast")}
      </h1>
      <TaxRulesWarning />
      {/* On narrow screens the results sit below every input (#11961). A jump
          rather than a copy keeps the verdict with its caveats. */}
      {forecastKey !== null && !err && (
        <button
          type="button"
          data-testid="jump-to-verdict"
          // Solid, as this one sits on the page background in either theme.
          className="rounded-full bg-blue-600 px-4 py-2 text-sm font-semibold text-white lg:hidden"
          onClick={() =>
            (
              document.getElementById("savings-verdict") ??
              document.getElementById("pension-future-heading")
            )?.scrollIntoView({ behavior: "smooth" })
          }
        >
          {t("pensionForecast.jumpToResult")}
        </button>
      )}
      {owner && (
        <PlanStatusView
          owner={owner}
          state={planStatus}
          gaps={planGaps}
          where="forecast"
          stale={stale}
        />
      )}
      {/* The summary page lives under Reports, so it follows that tab (#12100). */}
      {owner && isModeEnabled("reports", tabs, disabledTabs) && (
        <p>
          <Link
            to={`/reports/plan-summary?${new URLSearchParams({ owner })}`}
            className="text-sm font-semibold underline"
          >
            {t("planSummary.printLink")}
          </Link>
        </p>
      )}
      <section
        aria-labelledby="pension-snapshot-heading"
        className="rounded-3xl bg-slate-900 p-6 text-white shadow-sm"
      >
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="space-y-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-blue-200">
              {t("pensionForecast.header.kicker")}
            </p>
            <h2
              id="pension-snapshot-heading"
              className="text-2xl font-semibold md:text-3xl"
            >
              {t("pensionForecast.header.heading")}
            </h2>
          </div>
          <div className="w-full md:w-auto">
            <label
              htmlFor="pension-owner"
              className="text-xs font-semibold uppercase tracking-wide text-blue-200"
            >
              {t("owner.label")}
            </label>
            <select
              id="pension-owner"
              value={owner}
              onChange={(event) => handleSelectOwner(event.target.value)}
              className="mt-1 w-full min-w-[12rem] rounded-md border border-white/30 bg-slate-900/60 px-3 py-2 text-sm font-medium text-white shadow-sm transition focus:border-white focus:outline-none focus:ring-2 focus:ring-white/60 focus:ring-offset-2 focus:ring-offset-slate-900 disabled:cursor-not-allowed disabled:border-white/10 disabled:text-blue-200/60"
              disabled={owners.length === 0}
            >
              {owners.map((o) => (
                <option key={o.owner} value={o.owner}>
                  {o.full_name?.trim() ? o.full_name : o.owner}
                </option>
              ))}
            </select>
            <ViewingOwner owners={owners} owner={owner} />
          </div>
        </div>
        <div className="mt-6 space-y-5">
          {/* Two separate groups instead of one undifferentiated list, per
              #7211 review follow-up: a single "Accounts included in this
              forecast" heading over everything was still a false claim,
              since no account list is ever sent to the forecast endpoint --
              the backend derives pension_pot_gbp itself via
              dc_pension_pot_gbp, which only recognises SIPP-family
              account_types. Grouping by countsTowardPensionForecast (the
              same check used to seed the pot above) keeps this honest: an
              account only appears in "used" if the backend would actually
              use it. Nothing is filtered off the page either way. */}
          {snapshotLoading ? (
            <p role="status" className="text-sm text-blue-100">
              {loadingText}
            </p>
          ) : accountDetails.length === 0 ? (
            <p className="text-sm text-blue-100">
              {t("pensionForecast.header.noLinkedPots")}
            </p>
          ) : (
            <>
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-blue-200">
                  {t("pensionForecast.header.includedAccountsHeading")}
                </p>
                <p className="mt-1 text-xs text-blue-100">
                  {t("pensionForecast.header.includedAccountsHelper")}
                  <GlossaryTerm id="defined-contribution" />
                </p>
                {includedAccounts.length > 0 ? (
                  <ul className="mt-3 flex flex-wrap gap-2">
                    {includedAccounts.map(({ key, link }) => (
                      <li
                        key={key}
                        className="rounded-full bg-emerald-400/20 px-3 py-1 text-xs font-medium text-emerald-100"
                      >
                        {link}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-3 text-sm text-blue-100">
                    {t("pensionForecast.header.noPensionAccounts")}
                  </p>
                )}
              </div>
              {otherAccounts.length > 0 && (
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-blue-200">
                    {t("pensionForecast.header.otherAccountsHeading")}
                  </p>
                  <ul className="mt-3 flex flex-wrap gap-2">
                    {otherAccounts.map(({ key, link }) => (
                      <li
                        key={key}
                        className="rounded-full bg-white/10 px-3 py-1 text-xs font-medium text-white"
                      >
                        {link}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {definedBenefitAccounts.length > 0 && (
                <p className="text-xs text-blue-100">
                  {withNode(
                    (accounts) =>
                      t("pensionForecast.header.definedBenefitExcluded", {
                        accounts,
                      }),
                    joinNodes(
                      definedBenefitAccounts.map(({ key, link }) => ({
                        key,
                        node: link,
                      })),
                    ),
                  )}
                </p>
              )}
            </>
          )}
          {unreadPensionRecords.length > 0 && (
            <p
              role="alert"
              className="rounded-2xl border border-yellow-300 bg-yellow-50 px-4 py-3 text-sm text-yellow-900"
            >
              {t("pensionForecast.header.unreadPensionRecord", {
                name: ownerName(owner),
              })}{" "}
              <Link
                to={`/accounts?${new URLSearchParams({ owner })}`}
                className="font-semibold underline"
              >
                {t("pensionForecast.header.unreadPensionRecordLink", {
                  name: ownerName(owner),
                })}
              </Link>
            </p>
          )}
        </div>
        <dl className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <SnapshotStat
            label={markPartial(t("pensionForecast.header.pensionPot"))}
            value={
              displayedPensionPot != null
                ? currencyFormatter.format(displayedPensionPot)
                : t("pensionForecast.header.notAvailable")
            }
            helper={
              displayedPensionPot == null
                ? undefined
                : partner
                  ? t("pensionForecast.header.householdTotal", { names })
                  : people[0]?.forecastPot == null
                    ? t("pensionForecast.header.pensionPotFromPortfolio")
                    : undefined
            }
          />
          <SnapshotStat
            label={t("pensionForecast.header.employeeContribution")}
            value={
              contributionsLoading
                ? loadingText
                : currencyFormatter.format(snapshotOwn)
            }
            note={defaultNote("own")}
            helper={
              contributionsLoading
                ? undefined
                : partnerContributions
                ? [
                    t("pensionForecast.header.householdTotal", { names }),
                    t("pensionForecast.header.contributionPerPerson", {
                      first: ownerName(owner),
                      firstAmount: currencyFormatter.format(monthlySavings),
                      second: ownerName(partner),
                      secondAmount: currencyFormatter.format(
                        partnerContributions.own,
                      ),
                    }),
                  ].join(" · ")
                : undefined
            }
          />
          <SnapshotStat
            label={t("pensionForecast.header.employerContribution")}
            value={
              contributionsLoading
                ? loadingText
                : currencyFormatter.format(snapshotEmployer)
            }
            note={defaultNote("employer")}
            helper={
              contributionsLoading
                ? undefined
                : [
              t("pensionForecast.header.totalContribution", {
                total: currencyFormatter.format(snapshotTotal),
              }),
              ...(partnerContributions
                ? [
                    t("pensionForecast.header.householdTotal", { names }),
                    t("pensionForecast.header.contributionPerPerson", {
                      first: ownerName(owner),
                      firstAmount: currencyFormatter.format(
                        employerContributionMonthly,
                      ),
                      second: ownerName(partner),
                      secondAmount: currencyFormatter.format(
                        partnerContributions.employer,
                      ),
                    }),
                  ]
                : []),
            ].join(" · ")
            }
          />
          {allLoaded && otherAccounts.length > 0 && (
            <SnapshotStat
              label={markPartial(t("pensionForecast.header.nonPensionSavings"))}
              value={currencyFormatter.format(savingsTotal)}
              helper={t("pensionForecast.header.nonPensionSavingsHelper", {
                names,
              })}
            />
          )}
        </dl>
        {people.length > 0 && (
          <HouseholdSavingsSnapshot
            people={people}
            accounts={priceAccounts}
            monthlyBudget={monthlyExpenses(budget, new Date().getFullYear())}
            retirementSpending={retirementSpendingNote}
            formatMoney={(value) => currencyFormatter.format(value)}
            onRetry={() => {
              if (ownerPortfolio.failed) ownerPortfolio.reload();
              if (partnerPortfolio.failed) partnerPortfolio.reload();
            }}
          />
        )}
      </section>
      {/* Once there are results the cashflow table needs the room (#12125). */}
      <div
        className={`grid gap-6 ${combined ? "md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]" : "md:grid-cols-2"}`}
      >
        <section
          className="touch-targets flex h-full flex-col max-md:min-w-0 gap-6 rounded-3xl border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] p-6 shadow-sm"
          aria-labelledby="pension-now-heading"
        >
          <header className="space-y-2">
            <p className="text-sm font-semibold uppercase tracking-wide text-[var(--surface-muted-color)]">
              {t("pensionForecast.now.kicker", "Now")}
            </p>
            <h2 id="pension-now-heading" className="text-2xl font-semibold text-[var(--surface-card-color)]">
              {t("pensionForecast.now.heading", "Adjust the plan to match your life today")}
            </h2>
            <p className="text-sm text-[var(--surface-muted-color)]">
              {t(
                "pensionForecast.now.description",
                "Change your pension contributions and spending, then press Forecast to update your retirement outlook.",
              )}
            </p>
          </header>
          {!readOnly && <PlanLockSwitches plans={plans} />}
          <fieldset disabled={planLocked} className="flex min-w-0 flex-col gap-6">
          <div className="space-y-5">
            <div className="space-y-2">
              <label className="block text-sm font-medium text-[var(--surface-muted-color)]" htmlFor="pension-partner">
                {t("pensionForecast.combine.label")}
              </label>
              <select
                id="pension-partner"
                value={partner}
                onChange={(event) =>
                  update({ partner: event.target.value || undefined })
                }
                className="w-full rounded-md border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] px-3 py-2 text-sm text-[var(--surface-card-color)]"
              >
                <option value="">{t("pensionForecast.combine.none")}</option>
                {owners
                  .filter((o) => o.owner !== owner)
                  .map((o) => (
                    <option key={o.owner} value={o.owner}>
                      {ownerName(o.owner)}
                    </option>
                  ))}
              </select>
            </div>
            <FormSection
              {...sections.section("you")}
              className="space-y-5"
              title={t("pensionForecast.sections.you")}
              summary={summarise(() =>
                personSectionSummary(
                  t,
                  wholePounds,
                  settings,
                  plannedRetirementAge,
                  linesMonthly ?? monthlySpending,
                ),
              )}
            >
            <SliderControl
              id="career-path"
              label={t("pensionForecast.careerPath.label", "Investment growth")}
              min={0}
              max={careerPathOptions.length - 1}
              step={1}
              value={careerPathIndex}
              onChange={(value) =>
                update({ career_path: careerPathOptions[value]?.id })
              }
              formatValue={(value) => {
                const option = careerPathOptions[value] ?? selectedCareerPath;
                return `${option.label} (${option.investmentGrowthPct}%)`;
              }}
              getValueText={(value) =>
                careerPathOptions[value]?.label ?? selectedCareerPath.label
              }
              marks={careerPathOptions.map((option, index) => ({
                value: index,
                label: option.label,
              }))}
              helper={selectedCareerPath.helper}
            />
            <p
              data-testid="growth-assumption-note"
              className="text-xs text-[var(--surface-muted-color)]"
            >
              {t(
                "pensionForecast.careerPath.cashNote",
                "This rate is applied to the whole pension pot, including any part of it held as cash. Cash inside a pension is not given a lower rate of its own.",
              )}
            </p>
            <SavingsGrowthControl
              value={settings.savings_growth_pct}
              onChange={(value) => update({ savings_growth_pct: value })}
              disabled={ownSettingsLoading}
            />
            <div id={PLANNED_CONTRIBUTION_ID}>
              <ContributionControl
                side="own"
                owner={owner}
                name={ownerName(owner)}
                id="monthly-savings"
                label={t(
                  "pensionForecast.monthlySavingsLabel",
                  "Your monthly pension contribution",
                )}
                loading={snapshotLoading}
                settings={settings}
                update={update}
                formatMoney={(value) => currencyFormatter.format(value)}
              />
            </div>
            <ContributionControl
              side="employer"
              owner={owner}
              name={ownerName(owner)}
              id="employer-contribution"
              label={t("pensionForecast.employerContributionLabel")}
              loading={snapshotLoading}
              settings={settings}
              update={update}
              formatMoney={(value) => currencyFormatter.format(value)}
            />
            <ContributionStartField
              value={settings.contribution_start_date}
              onChange={(value) => update({ contribution_start_date: value })}
            />
            {!snapshotLoading && (
            <p
              className={`text-xs ${
                totalMonthlyContribution >= PENSION_MONTHLY_ALLOWANCE_GBP
                  ? "font-medium text-amber-700"
                  : "text-[var(--surface-muted-color)]"
              }`}
              role="note"
            >
              {t("pensionForecast.allowance.helper", {
                total: currencyFormatter.format(totalMonthlyContribution),
                monthlyLimit: currencyFormatter.format(PENSION_MONTHLY_ALLOWANCE_GBP),
                annualLimit: currencyFormatter.format(PENSION_ANNUAL_ALLOWANCE_GBP),
              })}
            </p>
            )}
            <TaperWarning
              name={ownerName(owner)}
              settings={settings}
              formatMoney={(value) => currencyFormatter.format(value)}
            />
            <div className="space-y-3">
              <SliderControl
                id="monthly-spending"
                label={
                  // Budget lines make this today's total, which a retired year
                  // need not match (#11955).
                  itemisedBudget
                    ? t("pensionForecast.spendingLinesLabel")
                    : partner
                    ? t("pensionForecast.combine.householdSpending")
                    : t(
                        "pensionForecast.monthlySpendingLabel",
                        "Monthly spending in retirement",
                      )
                }
                min={500}
                max={10000}
                step={10}
                value={monthlySpending}
                onChange={(value) => setMonthlySpending(value)}
                disabled={itemisedBudget}
                formatValue={(value) =>
                  currencyFormatter.format(linesMonthly ?? value)
                }
                getValueText={(value) =>
                  currencyFormatter.format(linesMonthly ?? value)
                }
                helper={
                  itemisedBudget
                    ? t("pensionForecast.spendingFromLines", {
                        amount: currencyFormatter.format(
                          linesMonthly ?? monthlySpending,
                        ),
                      })
                    : spendingFromBudget !== undefined
                      ? t("pensionForecast.spendingFromBudget", {
                          amount: currencyFormatter.format(
                            Math.round(spendingFromBudget),
                          ),
                        })
                      : undefined
                }
              />
              <fieldset className="space-y-2">
                <legend className="text-xs font-medium text-[var(--surface-muted-color)]">
                  {t("pensionForecast.livingStandards.legend", {
                    year: UK_PENSION_FIGURES_TAX_YEAR,
                  })}
                </legend>
                <div
                  className="inline-flex rounded-full border border-[var(--surface-card-border)] p-0.5 text-xs"
                  role="group"
                  aria-label={t("pensionForecast.livingStandards.householdLabel")}
                >
                  {(["single", "couple"] as const).map((h) => (
                    <button
                      key={h}
                      type="button"
                      aria-pressed={household === h}
                      onClick={() => update({ household: h })}
                      className={`rounded-full px-3 py-1 font-medium transition ${
                        household === h
                          ? // Active state: intentionally theme-independent dark pill,
                            // readable in both themes (like the other accent active states).
                            "bg-slate-900 text-white"
                          : "bg-transparent text-[var(--surface-muted-color)] hover:bg-[var(--menu-hover-bg)]"
                      }`}
                    >
                      {t(`pensionForecast.livingStandards.household.${h}`)}
                    </button>
                  ))}
                </div>
                <div className="grid gap-2 sm:grid-cols-3">
                  {LIVING_STANDARDS.map((standard) => {
                    const monthly = livingStandardMonthly(household, standard);
                    const selected = monthlySpending === monthly;
                    return (
                      <button
                        key={standard}
                        type="button"
                        aria-pressed={selected}
                        disabled={itemisedBudget}
                        onClick={() => setMonthlySpending(monthly)}
                        className={`rounded-xl border px-3 py-2 text-left text-xs transition disabled:opacity-60 ${
                          selected
                            ? // Selected state: theme-independent blue accent border on
                            // theme-aware surface fill/text so it stays legible in dark mode.
                            "border-blue-500 bg-[var(--surface-muted-bg)] text-[var(--surface-card-color)]"
                            : "border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] text-[var(--surface-muted-color)] hover:border-[var(--surface-muted-color)]"
                        }`}
                      >
                        <span className="block font-semibold">
                          {t(`pensionForecast.livingStandards.${standard}`)}
                        </span>
                        <span className="block">
                          {t("pensionForecast.livingStandards.amount", {
                            monthly: wholePoundFormatter.format(monthly),
                            annual: wholePoundFormatter.format(
                              RETIREMENT_LIVING_STANDARDS_ANNUAL_GBP[household][standard],
                            ),
                          })}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs text-[var(--surface-muted-color)]">
                  {t("pensionForecast.livingStandards.helper")}
                </p>
              </fieldset>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <p className="block text-sm font-medium text-[var(--surface-muted-color)]" id="age-now-label">
                  {t("pensionForecast.ages.ageNowLabel")}
                </p>
                <p
                  className="rounded-md border border-[var(--surface-card-border)] bg-[var(--surface-muted-bg)] px-3 py-2 text-sm text-[var(--surface-card-color)]"
                  aria-labelledby="age-now-label"
                >
                  {displayedWholeAge ?? "—"}
                </p>
                <p className="text-xs text-[var(--surface-muted-color)]">
                  {displayedDob
                    ? t("pensionForecast.ages.ageNowHelper", { dob: displayedDob })
                    : profileError
                      ? t("pensionForecast.ages.ageNowLoadFailed", {
                          error: profileError,
                        })
                      : t("pensionForecast.ages.ageNowUnknown")}
                </p>
              </div>
              <div className="space-y-2">
                <label className="block text-sm font-medium text-[var(--surface-muted-color)]" htmlFor="retirement-age">
                  {t("pensionForecast.ages.retirementAgeLabel")}
                </label>
                <input
                  id="retirement-age"
                  type="number"
                  className="w-full rounded-md border border-[var(--surface-card-border)] px-3 py-2 text-sm shadow-sm focus:border-[var(--surface-muted-color)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]"
                  value={plannedRetirementAge}
                  onChange={(e) =>
                    numberFields.onInput("retirement_age", e.target.value)
                  }
                  min={retirementAgeFloor}
                  // Matches the backend's `le=100` on retirement_age.
                  max={100}
                  placeholder={t("pensionForecast.ages.retirementAgePlaceholder")}
                  aria-describedby="retirement-age-description"
                />
                <p id="retirement-age-description" className="text-xs text-[var(--surface-muted-color)]">
                  {displayedStatePensionAge != null
                    ? t("pensionForecast.ages.retirementAgeHelper", {
                        spa: displayedStatePensionAge,
                      })
                    : t("pensionForecast.ages.retirementAgeHelperNoSpa")}
                </p>
                {pensionAccessAge != null && (
                  <p className="text-xs text-[var(--surface-muted-color)]">
                    {t("pensionForecast.ages.retirementAgeAccessHelper", {
                      age: pensionAccessAge,
                    })}
                  </p>
                )}
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                {/* Relabelled from "Death age" -- blunt phrasing for this
                    audience -- to "Plan until age" (#7211). The underlying
                    field/param name (`deathAge`) is unchanged, so error
                    messages that already reference it (#7134) still work. */}
                <label className="block text-sm font-medium text-[var(--surface-muted-color)]" htmlFor="death-age">
                  {t("pensionForecast.header.deathAgeLabel")}
                </label>
                <input
                  id="death-age"
                  type="number"
                  className="w-full rounded-md border border-[var(--surface-card-border)] px-3 py-2 text-sm shadow-sm focus:border-[var(--surface-muted-color)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]"
                  value={deathAgeText}
                  onChange={(e) => numberFields.onInput("death_age", e.target.value)}
                  required
                  min={50}
                  max={120}
                  aria-describedby="death-age-description"
                />
                <p id="death-age-description" className="text-xs text-[var(--surface-muted-color)]">
                  {t("pensionForecast.header.deathAgeHelper")}{" "}
                  {t("pensionForecast.header.deathAgeChoice")}{" "}
                  {/* Linked, not quoted: the app states no chance of living to any age. */}
                  <a
                    href={OFFICIAL_GUIDANCE_URLS.lifeExpectancy}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline"
                  >
                    {t("pensionForecast.header.lifeExpectancyLink")}
                  </a>
                </p>
              </div>
              <div className="space-y-2">
                <label className="block text-sm font-medium text-[var(--surface-muted-color)]" htmlFor="state-pension">
                  {t("pensionForecast.statePensionLabel", "State pension (£/yr)")}
                </label>
                <input
                  id="state-pension"
                  type="number"
                  className="w-full rounded-md border border-[var(--surface-card-border)] px-3 py-2 text-sm shadow-sm focus:border-[var(--surface-muted-color)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring-color)]"
                  value={statePension}
                  onChange={(e) =>
                    numberFields.onInput("state_pension_annual", e.target.value)
                  }
                  min={0}
                  aria-describedby="state-pension-description"
                />
                <p id="state-pension-description" className="text-xs text-[var(--surface-muted-color)]">
                  {t("pensionForecast.header.statePensionHelper", {
                    year: UK_PENSION_FIGURES_TAX_YEAR,
                    weekly: currencyFormatter.format(FULL_NEW_STATE_PENSION_WEEKLY_GBP),
                    annual: wholePoundFormatter.format(FULL_NEW_STATE_PENSION_ANNUAL_GBP),
                  })}
                </p>
              </div>
            </div>
            </FormSection>
          </div>
          {owner && (
            <FormSection
              {...sections.section("pensions")}
              title={t("pensionForecast.sections.pensions")}
              summary={summarise(() =>
                pensionsSectionSummary(t, wholePounds, settings),
              )}
            >
            <PersonCashFields
              showTerms
              owner={owner}
              name={ownerName(owner)}
              settings={settings}
              update={update}
              profile={profile}
              loading={ownSettingsLoading}
              formatMoney={(value) => currencyFormatter.format(value)}
            />
            </FormSection>
          )}
          {partner && (
            <FormSection
              {...sections.section("partner")}
              title={t("pensionForecast.sections.partner", {
                name: ownerName(partner),
              })}
              summary={
                partnerPlan.loading
                  ? loadingText
                  : personSectionSummary(
                      t,
                      wholePounds,
                      partnerPlan.settings,
                      partnerPlan.settings.retirement_age ??
                        partnerProfile?.state_pension_age,
                    )
              }
            >
            <PartnerPensionFields
              owner={partner}
              name={ownerName(partner)}
              settings={partnerPlan.settings}
              update={partnerPlan.update}
              profile={partnerProfile}
              loading={partnerPlan.loading}
              formatMoney={(value) => currencyFormatter.format(value)}
            />
            </FormSection>
          )}
          {owner && (
            <FormSection
              {...sections.section("drawdown")}
              title={t("pensionForecast.drawdown.heading")}
              summary={summarise(() =>
                drawdownSectionSummary(t, savedDrawdown),
              )}
            >
            <DrawdownStrategy
              key={`${owner}+${partner}`}
              saved={savedDrawdown}
              update={updateDrawdown}
              loading={ownSettingsLoading || partnerPlan.loading}
            />
            </FormSection>
          )}
          {owner && (
            <FormSection
              {...sections.section("budget")}
              title={t("pensionForecast.budget.heading")}
              summary={summarise(() =>
                budgetSectionSummary(t, wholePounds, budget),
              )}
            >
            <HouseholdBudget
              householdKey={`${owner}+${partner}`}
              settings={budget}
              update={updateBudget}
              loading={ownSettingsLoading || partnerPlan.loading}
            />
            </FormSection>
          )}
          </fieldset>
          <div className="flex flex-wrap items-center justify-between gap-3">
            {shownSettingsError ? (
              <p role="alert" className="text-xs text-red-600">
                {t(`pensionForecast.settings.${shownSettingsError.kind}Failed`, {
                  error: shownSettingsError.message,
                })}
              </p>
            ) : (
              <PlanSaveStatus plans={plans} readOnly={readOnly} />
            )}
            {combined && (
              <button
                type="button"
                className="rounded-full border border-blue-600 px-4 py-2 text-sm font-semibold text-blue-700 lg:hidden"
                onClick={() =>
                  document
                    .getElementById("pension-future-heading")
                    ?.scrollIntoView({ behavior: "smooth" })
                }
              >
                {t("pensionForecast.jumpToResult")}
              </button>
            )}
            <button
              type="submit"
              disabled={!owner || forecastBlocked}
              className="rounded-full bg-blue-600 disabled:cursor-not-allowed disabled:opacity-60 px-5 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-400 focus:ring-offset-2"
            >
              {t("pensionForecast.forecastButton", "Forecast")}
            </button>
          </div>
        </section>
        <section
          className="flex h-full flex-col max-md:min-w-0 gap-4 rounded-3xl border border-[var(--surface-card-border)] bg-[var(--surface-muted-bg)] p-6"
          aria-labelledby="pension-future-heading"
        >
          <header className="space-y-1">
            <p className="text-sm font-semibold uppercase tracking-wide text-[var(--surface-muted-color)]">
              {t("pensionForecast.future.kicker", "Future you")}
            </p>
            <h2 id="pension-future-heading" className="text-2xl font-semibold text-[var(--surface-card-color)]">
              {t("pensionForecast.future.heading", "See what retirement could look like")}
            </h2>
            {timelinePlan && (
              <button
                type="button"
                className="text-sm font-medium text-[var(--surface-card-color)] underline"
                onClick={() =>
                  document
                    .getElementById(RETIREMENT_TIMELINE_ID)
                    ?.scrollIntoView({ behavior: "smooth" })
                }
              >
                {t("pensionForecast.timeline.jump")}
              </button>
            )}
          </header>
          {err && <p className="text-sm text-red-600">{err}</p>}
          {stale && (
            <p
              role="status"
              className="rounded-2xl border border-yellow-300 bg-yellow-50 px-4 py-3 text-sm font-medium text-yellow-900"
            >
              {t("pensionForecast.future.outOfDate")}
            </p>
          )}
          {/* Outside the results: it is about saved inputs, not the last run. */}
          {owner && (
            <PensionContributionGapNote
              owner={owner}
              name={ownerName(owner)}
              refreshKey={savedVersion}
              formatMoney={(value) => currencyFormatter.format(value)}
            />
          )}
          {partner && (
            <PensionContributionGapNote
              owner={partner}
              name={ownerName(partner)}
              refreshKey={partnerPlan.savedVersion}
              formatMoney={(value) => currencyFormatter.format(value)}
            />
          )}
          <div
            className={`flex flex-col gap-4 ${stale ? "opacity-60" : ""}`}
            data-testid="pension-results"
            data-stale={stale}
          >
            {(combined || retirementIncomeTotal != null) && (
              <p
                data-testid="figures-rounded-note"
                className="text-xs text-[var(--surface-muted-color)]"
              >
                {t("pensionForecast.figuresRounded")}
              </p>
            )}
            {planEnd && (
              <p
                data-testid="plan-end-note"
                className="text-xs text-[var(--surface-muted-color)]"
              >
                {t("pensionForecast.future.planEnd", {
                  year: planEnd.year,
                  name: planEnd.name,
                  age: planEnd.age,
                  until: planEnd.age + 1,
                  defaultValue:
                    "Results run to {{year}}, the last year of {{name}}'s plan (age {{age}}, the year before their \"Plan until age\" of {{until}}). Each person's forecast stops at their own \"Plan until age\", and the table ends in the year the last plan ends.",
                })}
              </p>
            )}
            {combined && (
              <CombinedPensionCashflow
                {...combined}
                drawdown={drawdown}
                savingsGrowthPct={settings.savings_growth_pct}
                formatMoney={formatProjectedMoney}
                formatExact={(value) => currencyFormatter.format(value)}
                besideVerdict={
                  !stale && (
                    <>
                      <PlanHeadroom
                        key={forecastKey}
                        people={combined.people}
                        targetAnnual={combined.targetAnnual}
                        budget={combined.budget}
                        isas={combined.isas}
                        drawdown={drawdown}
                        savingsGrowthPct={settings.savings_growth_pct}
                        currentAge={combined.people[0].forecast.current_age}
                        deathAge={deathAge}
                        forecastAt={requestOwnForecast}
                        personFrom={(forecast) =>
                          cashflowPerson(owner, forecast, settings)
                        }
                        formatMoney={formatProjectedMoney}
                      />
                      <RetirementAgeComparison
                        key={`what-ifs-${forecastKey}`}
                        people={combined.people}
                        targetAnnual={combined.targetAnnual}
                        budget={combined.budget}
                        isas={combined.isas}
                        drawdown={drawdown}
                        savingsGrowthPct={settings.savings_growth_pct}
                        currentAge={combined.people[0].forecast.current_age}
                        deathAge={deathAge}
                        forecastAt={requestOwnForecast}
                        personFrom={(forecast) => cashflowPerson(owner, forecast, settings)}
                        lowerGrowth={
                          lowerCareerPath && {
                            from: selectedCareerPath.investmentGrowthPct,
                            to: lowerCareerPath.investmentGrowthPct,
                            load: () =>
                              peopleWith(lowerCareerPath.investmentGrowthPct),
                          }
                        }
                        longerPlan={{
                          until: partner
                            ? Math.min(
                                deathAge,
                                partnerPlan.settings.death_age ?? DEFAULT_DEATH_AGE,
                              )
                            : deathAge,
                          load: (age) =>
                            peopleWith(selectedCareerPath.investmentGrowthPct, age),
                        }}
                        formatMoney={formatProjectedMoney}
                      >
                        {combined.people.length > 1 && (
                          <SurvivorWhatIf
                            key={`survivor-${forecastKey}`}
                            people={combined.people}
                            targetAnnual={combined.targetAnnual}
                            budget={combined.budget}
                            isas={combined.isas}
                            drawdown={drawdown}
                            savingsGrowthPct={settings.savings_growth_pct}
                            formatMoney={formatProjectedMoney}
                          />
                        )}
                        <PartTimeWhatIf
                          key={`part-time-${forecastKey}`}
                          people={combined.people}
                          targetAnnual={combined.targetAnnual}
                          budget={combined.budget}
                          isas={combined.isas}
                          drawdown={drawdown}
                          savingsGrowthPct={settings.savings_growth_pct}
                          formatMoney={(value) => currencyFormatter.format(value)}
                        />
                      </RetirementAgeComparison>
                    </>
                  )
                }
              />
            )}
            {/* One person's results would mislead against household spending. */}
            {(!combined || !partner) && (
              <>
            {/* These figures come from the pot alone, before any annuity. */}
            {combined?.people[0]?.annuity && (
              <p role="note" className="text-sm text-[var(--surface-card-color)]">
                {t("pensionForecast.annuity.summaryExcludes")}
              </p>
            )}
            {combined?.people[0]?.otherIncome && (
              <p role="note" className="text-sm text-[var(--surface-card-color)]">
                {t("pensionForecast.otherIncome.summaryExcludes")}
              </p>
            )}
            {banner && !combined?.people[0]?.annuity && (
              <div
                className={`rounded-2xl border px-4 py-3 text-sm ${bannerClassName}`}
                role="status"
              >
                {banner.message}
                {desiredIncomeUsed != null &&
                  combined?.budget?.expense_items?.length ? (
                  <p className="mt-1 text-xs">
                    {t("pensionForecast.prediction.desiredFromLines")}
                  </p>
                ) : null}
              </div>
            )}
            <div className="space-y-3 text-sm text-[var(--surface-muted-color)]">
              {currentAge !== null && dob && forecastWholeAge !== null && (
                <InfoLine
                  label={t("pensionForecast.currentAge", {
                    age: forecastWholeAge,
                  })}
                  value={t("pensionForecast.birthDate", { dob })}
                />
              )}
              {retirementAge !== null && (
                <InfoLine
                  label={t("pensionForecast.retirementAge", { age: retirementAge })}
                />
              )}
              {pensionPot !== null && (
                <InfoLine
                  label={t("pensionForecast.pensionPot")}
                  value={currencyFormatter.format(pensionPot)}
                />
              )}
              {projectedPot !== null && retirementAge !== null && (
                <InfoLine
                  label={t("pensionForecast.projectedPot", "Projected pot at {{age}}", {
                    age: retirementAge,
                  })}
                  value={formatProjectedMoney(projectedPot)}
                />
              )}
            </div>
            {retirementIncomeBreakdown && (
              <PensionIncomeBreakdownTable
                heading={t("pensionForecast.incomeBreakdownHeading")}
                breakdown={retirementIncomeBreakdown}
                total={retirementIncomeTotal}
                retirementAge={retirementAge}
                statePensionAge={forecastStatePensionAge}
                formatMoney={formatProjectedMoney}
              />
            )}
            {!retirementIncomeBreakdown && retirementIncomeTotal != null && (
              <p className="rounded-2xl bg-[var(--surface-card-bg)] p-4 text-sm text-[var(--surface-muted-color)] shadow-sm">
                {t("pensionForecast.prediction.noBreakdown")}
              </p>
            )}
            {retirementIncomeTotal != null && (
              <div className="rounded-2xl bg-[var(--surface-card-bg)] p-4 text-sm shadow-sm">
                <p className="font-medium text-[var(--surface-card-color)]">
                  {t("pensionForecast.totalAnnualIncome")}: {totalAnnualIncomeFormatted}
                </p>
                <p className="text-[var(--surface-muted-color)]">
                  {t("pensionForecast.totalMonthlyIncome")}: {totalMonthlyIncomeFormatted}
                </p>
              </div>
            )}
            {data.length > 0 && (
              <ForecastIncomeChart
                data={data}
                formatMoney={formatProjectedMoney}
              />
            )}
              </>
            )}
          </div>
        </section>
      </div>
      {timelinePlan && (
        <RetirementTimeline
          {...timelinePlan}
          stale={stale}
          formatMoney={(value) => currencyFormatter.format(value)}
        />
      )}
      <PlanChangeLog plans={plans} owners={owners} />
      {owner && <RetirementReadinessCard owner={owner} />}
      <OfficialServicesCard />
    </form>
  );
}

function SnapshotStat({
  label,
  value,
  helper,
  note,
}: {
  label: string;
  value: string;
  helper?: string;
  note?: string;
}) {
  return (
    <div className="rounded-2xl bg-white/10 p-4">
      <dt className="text-sm font-medium text-blue-100">{label}</dt>
      <dd className="mt-2 text-2xl font-semibold">{value}</dd>
      {note && <p className="mt-1 text-xs text-amber-200">{note}</p>}
      {helper && <p className="mt-1 text-xs text-blue-100">{helper}</p>}
    </div>
  );
}

function InfoLine({
  label,
  value,
}: {
  label: string;
  value?: ReactNode;
}) {
  return (
    <div className="rounded-xl bg-[var(--surface-card-bg)] p-3 shadow-sm">
      <p className="text-sm font-medium text-[var(--surface-card-color)]">{label}</p>
      {value && <p className="text-xs text-[var(--surface-muted-color)]">{value}</p>}
    </div>
  );
}

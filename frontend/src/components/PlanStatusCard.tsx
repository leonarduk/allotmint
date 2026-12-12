import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { useConfig } from '../ConfigContext';
import { useAccountLinks } from '../hooks/useAccountLinks';
import type { PlanGap, PlanPerson } from '../hooks/usePlanGaps';
import {
  formatPlanMoney,
  formatProjectedMoney,
  lumpSumEndText,
  savingsVerdictText,
} from '../lib/savingsVerdictText';
import { accountPagePath, isModeEnabled } from '../routes/registry';
import { monthlyExpenses } from '../utils/expenses';
import {
  ADD_TRANSACTION_QUERY,
  PLANNED_CONTRIBUTION_ID,
  ownerPath,
} from '../utils/planLinks';
import { savingsGrowthText } from '../utils/savingsGrowth';
import {
  CAREER_PATH_GROWTH_PCT,
  careerPathId,
  planVerdict,
  type PlanInput,
} from '../utils/savedPlan';
import { isSetupGap } from '../utils/setupGaps';
import type { PensionForecastSettings } from '../api';
import GlossaryTerm from './GlossaryTerm';
import HowWorkedOut from './HowWorkedOut';
import { DATA_FRESHNESS_ID } from '../lib/dataFreshness';
import PlanNote from './PlanNote';
import PlanVerdictWorking from './PlanVerdictWorking';
import { RETIREMENT_TIMELINE_ID } from './RetirementTimeline';
import { SetupGapItem } from './SetupGapItem';

/**
 * Plan status (#12071): the saved plan's verdict, what it rests on and the
 * data it is missing, in one place. Information only: it states the forecast's
 * own result and the gaps, and recommends nothing.
 */

export type PlanStatusState =
  /** `waitingFor` names who is being forecast, once their inputs are read. */
  | { kind: 'loading'; waitingFor?: string[] }
  /** On Pension Forecast: nothing run yet for the people now chosen. */
  | { kind: 'notRun' }
  | { kind: 'needsSalary' }
  | { kind: 'error'; message: string }
  | {
      kind: 'ready';
      settings: PensionForecastSettings;
      /** Null when the plan has no household cashflow, so no verdict. */
      plan: PlanInput | null;
      people: PlanPerson[];
      /** Set when this is a stored result, not one just worked out (#12122). */
      asOf?: { at: number; refreshing: boolean; error?: string };
    };

/** Where the card is shown: the Dashboard, Pension Forecast or the end of setup. */
type Where = 'dashboard' | 'forecast' | 'setup';

const linkClass = 'font-semibold underline';

function GapLink({
  to,
  where,
  children,
}: {
  to: string;
  where: Where;
  children: string;
}) {
  const { pathname, search } = useLocation();
  // A section on this page. index.html sets <base href="/">, so a bare "#..."
  // would open the Dashboard: the link has to name the page it is on.
  if (to.startsWith('#')) {
    return (
      <a href={`${pathname}${search}${to}`} className={linkClass}>
        {children}
      </a>
    );
  }
  return (
    <Link to={to} className={linkClass} data-where={where}>
      {children}
    </Link>
  );
}

/** One flagged account: its dates and where to put it right (#12075). */
function AccountGap({
  gap,
  where,
}: {
  gap: PlanGap & { kind: 'staleAccount' };
  where: Where;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const linksFor = useAccountLinks(
    where === 'dashboard' ? location : { pathname: '/', search: '' }
  );
  const { row, name } = gap;
  const links = linksFor(row.owner, row.account.account_type);
  return (
    <>
      {t('planStatus.gaps.account', {
        account: name,
        flags: t('dataFreshness.stale'),
        updated: row.holdingsUpdated ?? '—',
        transaction: row.latestTransaction ?? '—',
        checked: row.lastChecked ?? '—',
      })}{' '}
      <Link
        to={links.update}
        className={`${linkClass} mr-2`}
        aria-label={t('dataFreshness.updateAria', { account: name })}
      >
        {t('dataFreshness.update')}
      </Link>
      <Link
        to={links.reconcile}
        className={linkClass}
        aria-label={t('dataFreshness.reconcileAria', { account: name })}
      >
        {t('dataFreshness.reconcile')}
      </Link>
    </>
  );
}

/** The two ways to make a contribution gap's record true (#12187). */
function ContributionGap({
  gap,
  where,
}: {
  gap: PlanGap & { kind: 'contributionsBelow' };
  where: Where;
}) {
  const { t } = useTranslation();
  const { tabs, disabledTabs } = useConfig();
  const { owner, account } = gap;
  // With no pension account known, Accounts opens on the person with no form:
  // it would preset whichever account comes first, such as an ISA.
  const recordPath = account
    ? `${accountPagePath(owner, account)}&${ADD_TRANSACTION_QUERY}`
    : ownerPath('/accounts', owner);
  return (
    <>
      {t('planStatus.gaps.contributionsBelow', {
        name: gap.name,
        recorded: formatPlanMoney(gap.recorded),
        planned: formatPlanMoney(gap.planned),
      })}{' '}
      {isModeEnabled('accounts', tabs, disabledTabs) && (
        <Link to={recordPath} className={`${linkClass} mr-2`}>
          {t('planStatus.links.recordContribution')}
        </Link>
      )}
      <GapLink
        to={`${ownerPath('/pension/forecast', owner)}#${PLANNED_CONTRIBUTION_ID}`}
        where={where}
      >
        {t('planStatus.links.plannedAmount')}
      </GapLink>
    </>
  );
}

/** One gap, worded the same wherever the plan's gaps are listed. */
export function GapItem({ gap, where }: { gap: PlanGap; where: Where }) {
  const { t, i18n } = useTranslation();
  const { pathname } = useLocation();
  const readinessHref = (owner: string) =>
    where === 'forecast'
      ? '#retirement-readiness-heading'
      : ownerPath('/pension/forecast', owner);
  if (isSetupGap(gap)) return <SetupGapItem gap={gap} />;
  switch (gap.kind) {
    case 'unreadRecords':
      return (
        <>
          {t('planStatus.gaps.unreadRecords', { name: gap.name })}{' '}
          <GapLink
            to={`/accounts?${new URLSearchParams({ owner: gap.owner })}`}
            where={where}
          >
            {t('planStatus.links.accounts')}
          </GapLink>
        </>
      );
    case 'staleAccount':
      return <AccountGap gap={gap} where={where} />;
    case 'neverChecked':
      return (
        <>
          {t('planStatus.gaps.neverChecked', { count: gap.count })}{' '}
          {/* The plan summary lists gaps as "dashboard" from another page. */}
          <GapLink
            to={`${pathname === '/' ? '' : '/'}#${DATA_FRESHNESS_ID}`}
            where={where}
          >
            {t('planStatus.links.dataAsOf')}
          </GapLink>
        </>
      );
    case 'datesUnchecked':
      return <>{t('dataFreshness.loadFailed')}</>;
    case 'contributionsBelow':
      return <ContributionGap gap={gap} where={where} />;
    case 'unknownCharges':
      return (
        <>
          {t('planStatus.gaps.unknownCharges', {
            count: gap.unknown,
            total: gap.total,
          })}{' '}
          {where === 'forecast' && (
            <GapLink to="/" where={where}>
              {t('planStatus.links.charges')}
            </GapLink>
          )}
        </>
      );
    case 'readinessMissing':
      return (
        <>
          {t('planStatus.gaps.readinessMissing')}{' '}
          <GapLink to={readinessHref(gap.owner)} where={where}>
            {t('planStatus.links.readiness')}
          </GapLink>
        </>
      );
    case 'readinessStale':
      return (
        <>
          {t('planStatus.gaps.readinessStale', {
            date: new Date(gap.runDate).toLocaleDateString(i18n.language, {
              day: 'numeric',
              month: 'long',
              year: 'numeric',
            }),
          })}{' '}
          <GapLink to={readinessHref(gap.owner)} where={where}>
            {t('planStatus.links.readiness')}
          </GapLink>
        </>
      );
  }
}

/** The savings verdict; the plan summary (#12100) shows this same one. */
export function Verdict({ plan, at }: { plan: PlanInput; at?: number }) {
  const { t } = useTranslation();
  // Kept with the rows, so the working names the day they were worked out.
  const { verdict, today } = useMemo(() => {
    const now = at === undefined ? new Date() : new Date(at);
    return { verdict: planVerdict(plan, now), today: now };
  }, [plan, at]);
  const text = savingsVerdictText(
    t,
    verdict.rows,
    plan.people,
    formatProjectedMoney
  );
  // The "relies on" wording covers the cases where the outcome gets worse.
  const lumpSums = verdict.reliance
    ? t(
        verdict.reliance.without === 'runOut'
          ? 'pensionForecast.combine.lumpSumRelianceRunOut'
          : 'pensionForecast.combine.lumpSumRelianceThin',
        {
          count: verdict.reliance.count,
          year: verdict.reliance.runOutYear,
        }
      )
    : verdict.without &&
      lumpSumEndText(t, verdict.rows, verdict.without, formatProjectedMoney);
  return (
    <>
      <p
        role="status"
        data-testid="plan-status-verdict"
        className="font-medium"
      >
        {text ?? t('planStatus.noBalance')}
      </p>
      {text !== null && (
        <p className="text-xs">{t('pensionForecast.figuresRounded')}</p>
      )}
      {lumpSums && <p data-testid="plan-status-lump-sums">{lumpSums}</p>}
      {text !== null && (
        <HowWorkedOut
          figure={t('planStatus.heading')}
          testId="plan-status-working"
        >
          {() => (
            <PlanVerdictWorking plan={plan} verdict={verdict} today={today} />
          )}
        </HowWorkedOut>
      )}
    </>
  );
}

/** Retirement ages, growth and spending behind the verdict. */
export function RestsOn({
  plan,
  settings,
}: {
  plan: PlanInput;
  settings: PensionForecastSettings;
}) {
  const { t } = useTranslation();
  const path = careerPathId(settings.career_path);
  const lines = plan.budget?.expense_items?.length
    ? monthlyExpenses(plan.budget)
    : undefined;
  return (
    <ul className="list-disc space-y-1 pl-5" data-testid="plan-status-rests-on">
      <li>
        {plan.people.length === 1
          ? t('pensionForecast.combine.verdictRetirementAge', {
              age: plan.people[0].forecast.retirement_age,
            })
          : t('pensionForecast.combine.verdictRetirementAges', {
              ages: plan.people
                .map((p) => `${p.name} ${p.forecast.retirement_age}`)
                .join(', '),
            })}
      </li>
      <li>
        {t('planStatus.growth', {
          label: t(`pensionForecast.careerPath.${path}.label`),
          pct: CAREER_PATH_GROWTH_PCT[path],
        })}
      </li>
      <li>
        {lines !== undefined
          ? t('planStatus.spendingLines', { amount: formatPlanMoney(lines) })
          : t('planStatus.spendingTarget', {
              amount: formatPlanMoney(plan.targetAnnual / 12),
            })}
      </li>
      <li>
        {savingsGrowthText(t, plan.savingsGrowthPct)}
        {/* Undefined means held flat: the wording with "today's money". */}
        {plan.savingsGrowthPct === undefined && (
          <GlossaryTerm id="todays-money" />
        )}
      </li>
    </ul>
  );
}

/** Says that the verdict below is a stored one, and from when. */
function AsOf({
  at,
  refreshing,
  error,
}: {
  at: number;
  refreshing: boolean;
  error?: string;
}) {
  const { t, i18n } = useTranslation();
  const time = new Date(at).toLocaleString(i18n.language, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  return (
    <p data-testid="plan-status-as-of" className="font-semibold">
      {t('planStatus.asOf.time', { time })}{' '}
      {refreshing && t('planStatus.asOf.updating')}
      {error && (
        <span role="alert">{t('planStatus.asOf.failed', { error })}</span>
      )}
    </p>
  );
}

/** The first gap on its own, the rest behind a closed disclosure (#12182). */
function NextCheck({ gaps, where }: { gaps: PlanGap[]; where: Where }) {
  const { t } = useTranslation();
  const [next, ...rest] = gaps;
  return (
    <>
      <div data-testid="plan-status-next-check" data-gap={next.kind}>
        <GapItem gap={next} where={where} />
      </div>
      {rest.length > 0 && (
        <details data-testid="plan-status-more-checks">
          <summary className="cursor-pointer font-semibold">
            {t('planStatus.moreChecks', { count: rest.length })}
          </summary>
          <ul className="list-disc space-y-1 pl-5 pt-1">
            {rest.map((gap, index) => (
              <li key={`${gap.kind}-${index}`} data-gap={gap.kind}>
                <GapItem gap={gap} where={where} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/**
 * What is missing or out of date. Shown with a result; when the forecast
 * could not run, only if there is something missing, such as the date of
 * birth it needs (#12078).
 */
function GapList({
  state,
  gaps,
  where,
}: {
  state: PlanStatusState;
  gaps: PlanGap[] | null;
  where: Where;
}) {
  const { t } = useTranslation();
  const failed = state.kind === 'error' || state.kind === 'needsSalary';
  if (state.kind !== 'ready' && !(failed && gaps?.length)) return null;
  // A stored result has no data checks until a fresh run brings them (#12122).
  const stored = state.kind === 'ready' && state.asOf;
  if (stored && !stored.refreshing && gaps === null) return null;
  return (
    <div className="space-y-1" data-testid="plan-status-gaps">
      <p className="font-semibold">
        {t(gaps?.length ? 'planStatus.nextCheck' : 'planStatus.gapsHeading')}
      </p>
      {gaps === null ? (
        <p>{t('planStatus.gapsLoading')}</p>
      ) : gaps.length === 0 ? (
        <p>{t('planStatus.noGaps')}</p>
      ) : (
        <NextCheck gaps={gaps} where={where} />
      )}
    </div>
  );
}

/** The card itself, for whatever state the plan is in. */
export function PlanStatusView({
  state,
  gaps,
  where,
  stale = false,
  owner,
}: {
  state: PlanStatusState;
  gaps: PlanGap[] | null;
  where: Where;
  /** On Pension Forecast: the inputs changed since the results shown. */
  stale?: boolean;
  /** Whose plan this is, for the links while there is no result to say. */
  owner?: string;
}) {
  const { t } = useTranslation();
  const names =
    state.kind === 'ready' ? state.people.map((p) => p.name).join(' + ') : '';
  const holder =
    owner ?? (state.kind === 'ready' ? state.people[0]?.owner : undefined);
  const forecastPath = ownerPath('/pension/forecast', holder);
  return (
    <section
      aria-labelledby={`plan-status-heading-${where}`}
      data-testid="plan-status"
      className="space-y-3 rounded-2xl border border-blue-300 bg-blue-50 px-4 py-3 text-sm text-blue-900"
    >
      <h2
        id={`plan-status-heading-${where}`}
        className="text-base font-semibold"
      >
        {names
          ? t('planStatus.headingFor', { names })
          : t('planStatus.heading')}
      </h2>
      {state.kind === 'loading' && (
        // Not a live region: the card loads behind the page (#7229).
        <p data-testid="plan-status-loading">
          {state.waitingFor
            ? t('planStatus.waitingFor', {
                names: state.waitingFor.join(' + '),
              })
            : t('planStatus.loading')}
        </p>
      )}
      {state.kind === 'notRun' && <p>{t('planStatus.notRun')}</p>}
      {state.kind === 'needsSalary' && <p>{t('planStatus.needsSalary')}</p>}
      {state.kind === 'error' && (
        <p role="alert">{t('planStatus.error', { error: state.message })}</p>
      )}
      {state.kind === 'ready' && (
        <div className={`space-y-2 ${stale ? 'opacity-60' : ''}`}>
          {stale && <p role="status">{t('planStatus.stale')}</p>}
          {state.asOf && <AsOf {...state.asOf} />}
          {state.plan ? (
            <>
              <Verdict plan={state.plan} at={state.asOf?.at} />
              <p className="font-semibold">{t('planStatus.restsOnHeading')}</p>
              <RestsOn plan={state.plan} settings={state.settings} />
            </>
          ) : (
            <p data-testid="plan-status-verdict">{t('planStatus.noVerdict')}</p>
          )}
        </div>
      )}
      <GapList state={state} gaps={gaps} where={where} />
      {/* The owner's own note (#12191), once there is a verdict to note. */}
      {state.kind === 'ready' && state.people[0] && (
        <PlanNote owner={state.people[0].owner} />
      )}
      <p className="flex flex-wrap gap-x-4 gap-y-1">
        {where !== 'forecast' && (
          <Link to={forecastPath} className={linkClass}>
            {t('planStatus.links.forecast')}
          </Link>
        )}
        {/* The card's only way to Tax Tools: no gap links there. */}
        <Link to={ownerPath('/tax-tools', holder)} className={linkClass}>
          {t('planStatus.links.allowances')}
        </Link>
        {/* The timeline (#12081) is there once the forecast has a result. */}
        {state.kind === 'ready' && (
          <GapLink
            to={`${where === 'forecast' ? '' : forecastPath}#${RETIREMENT_TIMELINE_ID}`}
            where={where}
          >
            {t('planStatus.links.timeline')}
          </GapLink>
        )}
      </p>
      <p className="text-xs">{t('planStatus.infoOnly')}</p>
    </section>
  );
}

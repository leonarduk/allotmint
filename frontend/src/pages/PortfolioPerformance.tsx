import { Suspense, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  PerformanceScopeSelector,
  type PerformanceScope,
} from '../components/PerformanceScopeSelector';
import PortfolioDashboardSkeleton from '../components/skeletons/PortfolioDashboardSkeleton';
import TabbedPageHeading from '../components/TabbedPageHeading';
import { useConfig } from '../ConfigContext';
import {
  PERFORMANCE_TABS,
  PERIODS,
  parsePeriodDays,
  performanceTabPath,
  riskPeriodDays,
  type PerformanceTab,
} from '../lib/performanceTabs';
import { isModeEnabled } from '../pageManifest';
import type { GroupSummary, OwnerSummary } from '../types';
import { isDefaultGroupSlug } from '../utils/groups';
import { ownerDisplayName } from '../utils/owners';
import lazyWithDelay from '../utils/lazyWithDelay';

// Only the open tab is mounted, and each tab's code is its own chunk, so
// opening one never fetches another's data (they are all slow on a cold load).
const PerformanceDashboard = lazyWithDelay(
  () => import('../components/PerformanceDashboard')
);
const PerformanceDiagnosticsPanel = lazyWithDelay(
  () => import('../components/PerformanceDiagnosticsPanel')
);
const ReturnVsCashPanel = lazyWithDelay(
  () => import('../components/ReturnVsCashPanel')
);
const RiskReturn = lazyWithDelay(() => import('./RiskReturn'));
const Dividends = lazyWithDelay(() => import('./Dividends'));
const SectorPerformance = lazyWithDelay(() => import('./SectorPerformance'));
const TradingCosts = lazyWithDelay(() => import('./TradingCosts'));

interface Props {
  tab: PerformanceTab;
  /** Null until a bare /performance or /instrument has picked its default. */
  scope: PerformanceScope | null;
  owners: OwnerSummary[];
  groups: GroupSummary[];
}

function TabLinks({
  tab,
  scope,
  days,
}: {
  tab: PerformanceTab;
  scope: PerformanceScope | null;
  days: number;
}) {
  const { t } = useTranslation();
  const { tabs, disabledTabs } = useConfig();
  const visible = PERFORMANCE_TABS.filter(
    (item) => item.id === tab || isModeEnabled(item.mode, tabs, disabledTabs)
  );
  if (visible.length < 2) return null;
  return (
    <nav
      aria-label={t('portfolioPerformance.tabsLabel')}
      className="mb-3 flex flex-wrap gap-2"
    >
      {visible.map((item) => (
        <Link
          key={item.id}
          to={performanceTabPath(item.id, scope, days)}
          aria-current={item.id === tab ? 'page' : undefined}
          className={
            item.id === tab
              ? 'rounded bg-blue-700 px-3 py-1 text-white!'
              : 'rounded bg-[var(--surface-muted-bg)] px-3 py-1 text-[var(--surface-card-color)]!'
          }
        >
          {t(`portfolioPerformance.tabs.${item.id}`)}
        </Link>
      ))}
    </nav>
  );
}

/**
 * The shared period picker. On risk vs return the choices it cannot show are
 * disabled and the nearest one it can is selected, with a note saying so: the
 * picker never names a period other than the one on screen.
 */
function PeriodSelector({
  tab,
  days,
  onSelect,
}: {
  tab: PerformanceTab;
  days: number;
  onSelect: (days: number) => void;
}) {
  const { t } = useTranslation();
  const shown = tab === 'risk' ? riskPeriodDays(days) : days;
  const label = (value: number) =>
    t(`dashboard.rangeOptions.${PERIODS.find((p) => p.days === value)!.key}`);
  return (
    <>
      <label style={{ marginLeft: '0.5rem' }}>
        {t('portfolioPerformance.periodLabel')}
        <select
          value={shown}
          onChange={(e) => onSelect(Number(e.target.value))}
          style={{ marginLeft: '0.5rem' }}
        >
          {PERIODS.map((p) => (
            <option
              key={p.key}
              value={p.days}
              disabled={tab === 'risk' && riskPeriodDays(p.days) !== p.days}
            >
              {label(p.days)}
            </option>
          ))}
        </select>
      </label>
      {shown !== days && (
        <p
          role="note"
          data-testid="period-unavailable"
          className="text-sm opacity-80"
        >
          {t('portfolioPerformance.periodUnavailable', {
            chosen: label(days),
            shown: label(shown),
          })}
        </p>
      )}
    </>
  );
}

/** Dividends take one owner, or the household filtered to a group's members. */
function DividendsTab({
  scope,
  groups,
}: {
  scope: PerformanceScope;
  groups: GroupSummary[];
}) {
  const { t } = useTranslation();
  if (scope.kind === 'owner') return <Dividends owner={scope.owner} />;
  if (isDefaultGroupSlug(scope.slug)) return <Dividends />;
  const members = groups.find((g) => g.slug === scope.slug)?.members;
  if (!members) return <p>{t('common.loading')}</p>;
  return <Dividends group={scope.slug} members={members} />;
}

/** Trading costs cover one owner, a group's members, or every owner. */
function CostsTab({
  scope,
  owners,
  groups,
}: {
  scope: PerformanceScope;
  owners: OwnerSummary[];
  groups: GroupSummary[];
}) {
  const { t } = useTranslation();
  if (scope.kind === 'owner') {
    return <TradingCosts owners={owners} owner={scope.owner} />;
  }
  if (isDefaultGroupSlug(scope.slug)) return <TradingCosts owners={owners} />;
  const group = groups.find((g) => g.slug === scope.slug);
  if (!group) return <p>{t('common.loading')}</p>;
  return (
    <TradingCosts
      owners={owners}
      members={group.members}
      groupName={group.name}
    />
  );
}

const DIAGNOSTICS_HASH = '#diagnostics';

// The old /performance/:owner/diagnostics page (#12205). Closed by default and
// mounted only once open, so it never costs a fetch for those who skip it.
function DiagnosticsSection({
  owner,
  owners,
}: {
  owner: string;
  owners: OwnerSummary[];
}) {
  const { t } = useTranslation();
  const { hash } = useLocation();
  const [open, setOpen] = useState(hash === DIAGNOSTICS_HASH);
  useEffect(() => {
    if (hash !== DIAGNOSTICS_HASH) return;
    setOpen(true);
    document.getElementById('diagnostics')?.scrollIntoView?.();
  }, [hash]);
  return (
    <details
      id="diagnostics"
      className="mt-4"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{t('performanceDiagnostics.title', {
          owner: ownerDisplayName(owners, owner),
        })}</summary>
      {open && (
        <Suspense fallback={null}>
          <PerformanceDiagnosticsPanel owner={owner} />
        </Suspense>
      )}
    </details>
  );
}

function TabContent({
  tab,
  scope,
  days,
  owners,
  groups,
}: {
  tab: PerformanceTab;
  scope: PerformanceScope | null;
  days: number;
  owners: OwnerSummary[];
  groups: GroupSummary[];
}) {
  const owner = scope?.kind === 'owner' ? scope.owner : null;
  const group = scope?.kind === 'group' ? scope.slug : null;
  if (tab === 'overTime') {
    return (
      <>
        <PerformanceDashboard owner={owner} group={group} days={days} />
        {/* The cash comparison is per owner; there is no group figure. */}
        {owner && <ReturnVsCashPanel owner={owner} days={days} />}
        {owner && <DiagnosticsSection owner={owner} owners={owners} />}
      </>
    );
  }
  if (!scope) return null;
  if (tab === 'risk') {
    return (
      <RiskReturn
        owner={owner}
        group={group ?? undefined}
        days={riskPeriodDays(days)}
      />
    );
  }
  if (tab === 'sectors') {
    return <SectorPerformance owner={owner} group={group ?? undefined} />;
  }
  if (tab === 'costs') {
    return <CostsTab scope={scope} owners={owners} groups={groups} />;
  }
  return <DividendsTab scope={scope} groups={groups} />;
}

export default function PortfolioPerformance({
  tab,
  scope,
  owners,
  groups,
}: Props) {
  const navigate = useNavigate();
  const { search } = useLocation();
  const days = parsePeriodDays(new URLSearchParams(search).get('days'));

  return (
    <div className="container mx-auto px-4 pt-4">
      <TabbedPageHeading
        mode={PERFORMANCE_TABS.find((item) => item.id === tab)!.mode}
      />
      <TabLinks tab={tab} scope={scope} days={days} />
      <div>
        <PerformanceScopeSelector
          owners={owners}
          groups={groups}
          value={scope}
          onSelect={(next) => navigate(performanceTabPath(tab, next, days))}
        />
        {/* Sectors show their own fixed periods side by side; dividends and
            trading costs cover all recorded history. */}
        {(tab === 'overTime' || tab === 'risk') && (
          <PeriodSelector
            tab={tab}
            days={days}
            onSelect={(next) =>
              navigate(performanceTabPath(tab, scope, next), { replace: true })
            }
          />
        )}
      </div>
      <Suspense fallback={<PortfolioDashboardSkeleton />}>
        <TabContent
          tab={tab}
          scope={scope}
          days={days}
          owners={owners}
          groups={groups}
        />
      </Suspense>
    </div>
  );
}

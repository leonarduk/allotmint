import type { PerformanceScope } from '../components/PerformanceScopeSelector';
import type { Mode } from '../modes';
import { normaliseGroupSlug } from '../utils/groups';
import { decodePathSegment, encodePathSegment } from '../utils/urlUtils';

/**
 * The tabs of the Portfolio performance page (#12003). Each keeps its own mode
 * and URL, so old links, bookmarks and disabled-tab settings keep working.
 */
export type PerformanceTab =
  'overTime' | 'risk' | 'sectors' | 'dividends' | 'costs';

export const PERFORMANCE_TABS: readonly {
  id: PerformanceTab;
  mode: Mode;
  path: string;
}[] = [
  { id: 'overTime', mode: 'performance', path: '/performance' },
  { id: 'risk', mode: 'riskreturn', path: '/returns-volatility' },
  { id: 'sectors', mode: 'instrument', path: '/instrument' },
  { id: 'dividends', mode: 'dividends', path: '/dividends' },
  { id: 'costs', mode: 'tradingcosts', path: '/trading-costs' },
];

export function performanceTabForMode(mode: string): PerformanceTab | null {
  return PERFORMANCE_TABS.find((tab) => tab.mode === mode)?.id ?? null;
}

/** The shared period choices in days; 0 means all history. */
export const PERIODS = [
  { key: '1w', days: 7 },
  { key: '1m', days: 30 },
  { key: '1y', days: 365 },
  { key: '3y', days: 365 * 3 },
  { key: '5y', days: 365 * 5 },
  { key: '10y', days: 365 * 10 },
  { key: 'max', days: 0 },
] as const;

export const DEFAULT_PERIOD_DAYS = 365;
const RISK_MIN_DAYS = 365;
const RISK_MAX_DAYS = 365 * 10;

/** The period in the `days` query param, or the default for anything else. */
export function parsePeriodDays(value: string | null): number {
  const days = value === null || value === '' ? NaN : Number(value);
  return PERIODS.some((period) => period.days === days)
    ? days
    : DEFAULT_PERIOD_DAYS;
}

/**
 * The period the risk-vs-return chart shows for the chosen one. It needs at
 * least a year of daily returns and covers at most ten.
 */
export function riskPeriodDays(days: number): number {
  if (days === 0) return RISK_MAX_DAYS;
  return Math.max(days, RISK_MIN_DAYS);
}

interface RouteScope {
  /** Owner and group already resolved for the Over time tab. */
  owner: string | null;
  group: string | null;
  query: { owner: string | null; group: string | null };
  /** The path segment after the tab's own, e.g. /instrument/<group>. */
  segment: string | undefined;
  selectedGroup: string;
}

/**
 * The scope the open tab shows, read from its URL: household when unset. Null
 * while Over time or Performance by sector is still picking its default.
 */
export function performanceScope(
  tab: PerformanceTab,
  { owner, group, query, segment, selectedGroup }: RouteScope
): PerformanceScope | null {
  if (tab === 'overTime') {
    if (group) return { kind: 'group', slug: group };
    return owner ? { kind: 'owner', owner } : null;
  }
  if (query.owner) return { kind: 'owner', owner: query.owner };
  if (tab === 'sectors') {
    const slug = segment ? decodePathSegment(segment) : selectedGroup;
    return slug ? { kind: 'group', slug } : null;
  }
  return { kind: 'group', slug: normaliseGroupSlug(query.group) };
}

/** The URL of a tab showing `scope` over `days`. */
export function performanceTabPath(
  tab: PerformanceTab,
  scope: PerformanceScope | null,
  days: number
): string {
  const params = new URLSearchParams();
  let path = PERFORMANCE_TABS.find((item) => item.id === tab)!.path;
  // Over time and sectors keep their path forms (diagnostics hangs off the
  // former's), the others carry the scope in the query.
  if (scope?.kind === 'owner' && tab === 'overTime') {
    path += `/${encodePathSegment(scope.owner)}`;
  } else if (scope?.kind === 'group' && tab === 'sectors') {
    path += `/${encodePathSegment(scope.slug)}`;
  } else if (scope?.kind === 'group') params.set('group', scope.slug);
  else if (scope) params.set('owner', scope.owner);
  if (days !== DEFAULT_PERIOD_DAYS) params.set('days', String(days));
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

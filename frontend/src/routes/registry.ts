import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { TabsConfig } from '../ConfigContext';
import type { Mode } from '../modes';
import { DEFAULT_GROUP_SLUG } from '../utils/groups';
import { encodePathSegment } from '../utils/urlUtils';
import { assertNoCollisions, pluginPages } from '../plugin-host/registry';

export type RouteSection = 'user' | 'support' | 'standalone';
export type MenuSection = Extract<RouteSection, 'user' | 'support'>;
export type MenuCategory =
  | 'dashboard'
  | 'insights'
  | 'goals'
  | 'preferences'
  | 'operations';
/** How much the nav menu lists: the planner's short menu, or every page. */
export type MenuView = 'simple' | 'advanced';

export interface RoutePathContext {
  owner?: string;
  group?: string;
  selectedOwner?: string;
  selectedGroup?: string;
}

export interface RouteRegistryEntry {
  mode: Mode;
  routeSegment: string | null;
  section: RouteSection;
  menuCategory?: MenuCategory;
  priority?: number;
  /** Keep the mode routable (deep links, redirects, buildPathForMode) but
   *  exclude it from the nav menu built by getMenuEntries. */
  hideFromMenu?: boolean;
  /** Fold this entry into another mode's menu item while that mode is
   *  enabled (e.g. Screener lives as a tab of the Ideas page, #9852). It
   *  still gets its own menu item when the host mode is disabled. */
  menuMergedInto?: Mode;
  /** `app.modes.*` key for the menu label, when it differs from the mode. */
  menuLabelKey?: string;
  /** Listed in the simple (planner) menu (#12077), along with any tab folded
   *  into it by menuMergedInto. Everything else, new and plugin pages
   *  included, is listed only in the advanced menu. Routing ignores it. */
  simpleMenu?: boolean;
  /** One line on what the page shows, sent to the chat assistant so its
   *  list_pages tool can say which page answers a request (#11427). Every
   *  entry offered to the chat (see utils/chatPages.ts) should have one. */
  chatPurpose?: string;
  /** How the page can be scoped (query or path params such as `owner`,
   *  `group`, `ticker`), for the same chat tool. */
  chatParams?: readonly string[];
  defaultPath: (context: RoutePathContext) => string;
  routePath?: string;
  lazyComponent?: LazyExoticComponent<ComponentType>;
}

export interface DerivedRoute {
  mode: Mode;
  routeSegment: string | null;
  slug: string;
  /** True when the first path segment matches no page (#12200). The mode is
   *  then only a placeholder: callers render a not-found page, not that mode. */
  notFound?: true;
}

export interface RouteScopeQuery {
  group: string | null;
  owner: string | null;
  account: string | null;
}

export function readRouteScopeQuery(search: string): RouteScopeQuery {
  const params = new URLSearchParams(search);
  return {
    group: params.get('group'),
    owner: params.get('owner'),
    account: params.get('account'),
  };
}

/** The Account management page with one household user's account selected. */
/** The Accounts page for one account; `tx` opens that ledger row for editing. */
export function accountPagePath(owner: string, account: string, tx?: string | null): string {
  const params = new URLSearchParams({ owner, account });
  if (tx) params.set("tx", tx);
  return `/accounts?${params}`;
}

const lazyPage = (loader: Parameters<typeof lazy>[0]) => lazy(loader);
const routeContext = ({
  owner,
  group,
  selectedOwner,
  selectedGroup,
}: RoutePathContext) => ({
  owner: owner ?? selectedOwner ?? '',
  group: group ?? selectedGroup ?? '',
});

const FREE_ROUTE_REGISTRY: RouteRegistryEntry[] = [
  {
    mode: 'group',
    simpleMenu: true,
    chatPurpose:
      'Dashboard for a group of account holders: total value, holdings, account holders and accounts.',
    chatParams: ['group'],
    routeSegment: null,
    section: 'user',
    menuCategory: 'dashboard',
    priority: 0,
    defaultPath: ({ group, selectedGroup }) => {
      // Always carry an explicit `group` query param, even for the default
      // slug: a bare '/' collides with the Family MVP entry-path redirect
      // (App.tsx's getFamilyMvpRedirectPath fires on '/' with no query),
      // which silently bounced this menu link to the transactions/input page
      // instead of the group view (#5075).
      const resolvedGroup = group ?? selectedGroup ?? DEFAULT_GROUP_SLUG;
      return `/?group=${resolvedGroup || DEFAULT_GROUP_SLUG}`;
    },
  },
  {
    // Plot mode: the optional gamified skin. Mounted with a wildcard
    // routePath so its own nested screens (/plot/crops/:ticker, /plot/chores)
    // resolve inside PlotApp, and listed in
    // STANDALONE_ROUTES_WITHOUT_APP_HEADER because it renders full-bleed game
    // chrome instead of the classic AppHeader.
    mode: 'plot',
    chatPurpose: 'Gamified allotment view of the portfolio (optional skin).',
    routeSegment: 'plot',
    section: 'user',
    menuCategory: 'dashboard',
    priority: 3,
    defaultPath: () => '/plot',
    routePath: '/plot/*',
    lazyComponent: lazyPage(() => import('../gamified/PlotApp')),
  },
  {
    // The Markets page: Market overview tab here, Your movers tab at /movers.
    mode: 'market',
    chatPurpose:
      'Markets, Market overview tab: market-wide indices, sectors and headlines.',
    menuLabelKey: 'markets',
    routeSegment: 'market',
    section: 'user',
    menuCategory: 'dashboard',
    simpleMenu: true,
    priority: 5,
    defaultPath: () => '/market',
  },
  {
    mode: 'movers',
    chatPurpose:
      'Markets, Your movers tab: biggest daily and period price movers among held and watched instruments.',
    routeSegment: 'movers',
    section: 'user',
    menuCategory: 'dashboard',
    menuMergedInto: 'market',
    priority: 10,
    defaultPath: () => '/movers',
  },
  {
    // Sits with Market overview in the first (dashboard) menu column: both
    // are market-wide reference views rather than portfolio insights.
    mode: 'instrument',
    // The Performance by sector tab of the Portfolio performance page (#12003).
    chatPurpose:
      'Sector analysis: holdings grouped by sector and region for a group.',
    chatParams: ['group', 'owner'],
    routeSegment: 'instrument',
    section: 'user',
    menuCategory: 'dashboard',
    menuMergedInto: 'performance',
    priority: 6,
    defaultPath: (context) => {
      const { group } = routeContext(context);
      return group ? `/instrument/${group}` : '/instrument';
    },
  },
  {
    mode: 'owner',
    routeSegment: 'portfolio',
    section: 'user',
    menuCategory: 'dashboard',
    // The merged dashboard (mode 'group') already exposes the owner-scoped
    // view with import/reconcile/export via its owner tabs (#6716); the
    // duplicate 'Portfolio' entry stays routable but is hidden from the nav.
    hideFromMenu: true,
    priority: 30,
    defaultPath: (context) => {
      const { owner } = routeContext(context);
      return owner ? `/?owner=${encodeURIComponent(owner)}` : '/portfolio';
    },
  },
  {
    mode: 'performance',
    simpleMenu: true,
    chatPurpose:
      'Portfolio performance: returns over time against benchmarks, with Risk vs return, Performance by sector, Dividends and Trading costs tabs.',
    chatParams: ['owner', 'group'],
    routeSegment: 'performance',
    section: 'user',
    menuCategory: 'dashboard',
    menuLabelKey: 'portfolioperformance',
    priority: 40,
    defaultPath: (context) => {
      const { owner, group } = routeContext(context);
      // Owner scope keeps its existing path-segment form (and with it the
      // /performance/:owner/diagnostics deep link). Group scope carries a
      // `group` query param instead -- there's no separate path form for it,
      // so a bare owner-less group slug never collides with an owner slug in
      // the same position (#7228).
      if (owner) return `/performance/${owner}`;
      if (group) return `/performance?group=${group}`;
      return '/performance';
    },
  },
  {
    // The Transactions tab of Asset Mix (#12032).
    mode: 'transactions',
    chatPurpose:
      'Asset mix, Transactions tab: trades, dividends and cash newest first; view-only, edit on the accounts page.',
    chatParams: ['owner', 'account', 'ticker'],
    routeSegment: 'transactions',
    section: 'user',
    menuCategory: 'dashboard',
    menuMergedInto: 'allocation',
    priority: 25,
    // The menu entry (shown only when Asset Mix is disabled) opens the transaction list (newest first, add/amend/delete);
    // the /input holdings-entry screen stays reachable from a link on it.
    defaultPath: () => '/transactions',
  },
  {
    // Received dividend income by period and holding (#7831). A tab of the
    // Portfolio performance page (#12003).
    mode: 'dividends',
    chatPurpose: 'Dividend income received, by period and by holding.',
    chatParams: ['owner', 'group'],
    routeSegment: 'dividends',
    section: 'user',
    menuCategory: 'dashboard',
    menuMergedInto: 'performance',
    priority: 26,
    defaultPath: () => '/dividends',
  },
  {
    // Return vs volatility scatter of the group, owners, accounts and
    // benchmark indices. A tab of the Portfolio performance page (#12003).
    mode: 'riskreturn',
    chatPurpose:
      'Return versus volatility scatter of the group, account holders, accounts and benchmarks.',
    chatParams: ['owner', 'group'],
    routeSegment: 'returns-volatility',
    section: 'user',
    menuCategory: 'dashboard',
    menuMergedInto: 'performance',
    priority: 42,
    defaultPath: () => '/returns-volatility',
  },
  {
    // What each trade cost, and the same trades under other tariffs (#11670).
    // A tab of the Portfolio performance page.
    mode: 'tradingcosts',
    chatPurpose:
      'What each trade cost, and the same trades priced under other tariffs.',
    chatParams: ['owner', 'group'],
    routeSegment: 'trading-costs',
    section: 'user',
    menuCategory: 'dashboard',
    menuMergedInto: 'performance',
    priority: 44,
    defaultPath: () => '/trading-costs',
  },
  {
    // Idle cash against cited, wrapper-eligible rates (#11671). A tab of the
    // Tax & Cash page (#12035).
    mode: 'cashdrag',
    chatPurpose:
      'Idle cash and what it could earn at cited, wrapper-eligible rates.',
    routeSegment: 'cash-drag',
    section: 'user',
    menuCategory: 'goals',
    menuMergedInto: 'taxtools',
    priority: 143,
    defaultPath: () => '/cash-drag',
    routePath: '/cash-drag',
    lazyComponent: lazyPage(() => import('../pages/TaxAndCash')),
  },
  {
    // The Ideas page (#9852): Signals tab here, Screen tab at /screener,
    // Watchlist tab at /watchlist.
    mode: 'trading',
    chatPurpose: 'Ideas: trading signals, with Screen and Watchlist tabs.',
    routeSegment: 'trading',
    section: 'user',
    menuCategory: 'insights',
    menuLabelKey: 'ideas',
    priority: 55,
    defaultPath: () => '/trading',
  },
  {
    mode: 'screener',
    chatPurpose: 'Screen instruments by valuation and technical criteria.',
    routeSegment: 'screener',
    section: 'user',
    menuCategory: 'insights',
    menuMergedInto: 'trading',
    priority: 60,
    defaultPath: () => '/screener',
  },
  {
    mode: 'timeseries',
    chatPurpose: "Admin: view and edit an instrument's price timeseries.",
    routeSegment: 'timeseries',
    section: 'support',
    menuCategory: 'operations',
    priority: 70,
    defaultPath: () => '/timeseries',
  },
  {
    mode: 'watchlist',
    chatPurpose:
      'Watchlist of instruments the user follows, with prices and changes.',
    routeSegment: 'watchlist',
    section: 'user',
    menuCategory: 'insights',
    menuMergedInto: 'trading',
    priority: 80,
    defaultPath: () => '/watchlist',
  },
  {
    // The Asset Mix page (#12005): Current tab here, Target tab at /strategy,
    // Transactions tab at /transactions.
    mode: 'allocation',
    simpleMenu: true,
    chatPurpose:
      'Asset mix, Current tab: allocation charts by asset class, sector, region and account.',
    menuLabelKey: 'assetMix',
    routeSegment: 'allocation',
    section: 'user',
    menuCategory: 'dashboard',
    priority: 85,
    defaultPath: () => '/allocation',
  },
  {
    mode: 'instrumentadmin',
    chatPurpose: 'Admin: instrument metadata (names, sectors, currencies).',
    routeSegment: 'instrumentadmin',
    section: 'support',
    menuCategory: 'operations',
    priority: 85,
    defaultPath: () => '/instrumentadmin',
  },
  {
    // The Target tab of Asset Mix, formerly the Strategy page (#9653, #12005).
    // The mode id stays 'rebalance' so saved tab
    // config keeps working; /rebalance redirects here (see LEGACY_SEGMENTS).
    mode: 'rebalance',
    chatPurpose:
      'Asset mix, Target tab (Strategy): target allocation, drift and rebalancing.',
    routeSegment: 'strategy',
    section: 'user',
    menuCategory: 'insights',
    menuMergedInto: 'allocation',
    priority: 86,
    defaultPath: () => '/strategy',
  },
  {
    mode: 'dataadmin',
    chatPurpose: 'Admin: data files and refresh jobs.',
    routeSegment: 'dataadmin',
    section: 'support',
    menuCategory: 'operations',
    priority: 90,
    defaultPath: () => '/dataadmin',
  },
  {
    mode: 'dataquality',
    chatPurpose: 'Admin: data quality checks such as stale or missing prices.',
    routeSegment: 'data-quality',
    section: 'support',
    menuCategory: 'operations',
    priority: 91,
    defaultPath: () => '/data-quality',
    routePath: '/data-quality',
    lazyComponent: lazyPage(() => import('../pages/DataQuality')),
  },
  {
    mode: 'datasources',
    chatPurpose: 'Admin: where each kind of data comes from.',
    routeSegment: 'data-sources',
    section: 'support',
    menuCategory: 'operations',
    priority: 91,
    defaultPath: () => '/data-sources',
    routePath: '/data-sources',
    lazyComponent: lazyPage(() => import('../pages/DataSources')),
  },
  {
    mode: 'awscosts',
    chatPurpose: 'Admin: AWS running costs.',
    routeSegment: 'aws-costs',
    section: 'support',
    menuCategory: 'operations',
    priority: 92,
    defaultPath: () => '/aws-costs',
    routePath: '/aws-costs',
    lazyComponent: lazyPage(() => import('../pages/AwsCostsAdmin')),
  },
  {
    mode: 'dataexplorer',
    chatPurpose: 'Admin: browse the raw stored data.',
    routeSegment: 'data-explorer',
    section: 'support',
    menuCategory: 'operations',
    priority: 92,
    defaultPath: () => '/data-explorer',
    routePath: '/data-explorer',
    lazyComponent: lazyPage(() => import('../pages/DataExplorer')),
  },
  {
    mode: 'reports',
    chatPurpose: 'Downloadable portfolio reports.',
    routeSegment: 'reports',
    section: 'user',
    menuCategory: 'dashboard',
    priority: 100,
    defaultPath: () => '/reports',
  },
  {
    // Custom portfolio query, formerly the bottom half of /screener (#9853).
    mode: 'query',
    chatPurpose:
      'Custom query over account holders, tickers, dates and metrics, with shareable links.',
    routeSegment: 'query',
    section: 'user',
    menuCategory: 'dashboard',
    priority: 101,
    defaultPath: () => '/query',
  },
  {
    // No lazyComponent here by design: <Alerts /> is rendered eagerly inside App.tsx via the
    // `mode === 'alerts'` branch, not via the standalonePageRoutes registry loop. This entry
    // exists solely so that deriveModeFromPathname('/alerts') returns 'alerts' and navigation
    // UI can be generated. standalonePageRoutes filters on `routePath && lazyComponent`, so
    // this entry is never added to the React Router <Route> list.
    //
    // The Alerts page (#12205): Recent here, Settings at /alert-settings.
    mode: 'alerts',
    chatPurpose:
      'Recent alerts raised on holdings, with acknowledge and links to the rule behind each; Settings sets the thresholds.',
    routeSegment: 'alerts',
    section: 'user',
    menuCategory: 'preferences',
    priority: 103,
    defaultPath: () => '/alerts',
  },
  {
    mode: 'alertsettings',
    chatPurpose:
      'Alert preferences for the signed-in user (thresholds and channels).',
    routeSegment: 'alert-settings',
    section: 'user',
    menuCategory: 'preferences',
    // The Settings tab of the Alerts page (#12205); it has its own menu entry
    // only when Alerts is disabled.
    menuMergedInto: 'alerts',
    priority: 104,
    // No `?owner=` here: AlertSettings resolves its own scope from a single
    // signed-in identity (profile email, else local_login_email/
    // demo_identity when auth is disabled), never from the portfolio owner
    // selected elsewhere in the UI -- a `?owner=` hint would only be
    // misleading (#7225 review round 3). See AlertSettings.tsx.
    defaultPath: () => '/alert-settings',
    routePath: '/alert-settings',
    lazyComponent: lazyPage(() => import('../pages/AlertSettings')),
  },
  {
    // Download every object of the owners the user can see, and restore it
    // owner by owner after a preview (#12101).
    mode: 'backup',
    chatPurpose:
      'Backup & restore: download all of your data as one file, and restore it from that file.',
    routeSegment: 'backup',
    section: 'user',
    menuCategory: 'preferences',
    priority: 105,
    defaultPath: () => '/backup',
    routePath: '/backup',
    lazyComponent: lazyPage(() => import('../pages/Backup')),
  },
  {
    mode: 'settings',
    chatPurpose:
      'Trading rules: holding periods and trade limits used by compliance checks.',
    // The Rules tab of Trading compliance (#12004); it has its own menu entry
    // only when that page is disabled. The mode id stays 'settings' so saved
    // tab config keeps working; /settings redirects here (see LEGACY_SEGMENTS).
    routeSegment: 'trading-rules',
    section: 'user',
    menuCategory: 'goals',
    menuMergedInto: 'trade-compliance',
    priority: 111,
    defaultPath: () => '/trading-rules',
  },
  {
    // Household users, their accounts and each account's transactions in one
    // place; account creation lives here and not in the group view (#11615).
    mode: 'accounts',
    simpleMenu: true,
    chatPurpose:
      "Household users and accounts; create accounts, and add, edit or delete transactions here.",
    chatParams: ['owner', 'account'],
    routeSegment: 'accounts',
    section: 'user',
    menuCategory: 'preferences',
    priority: 109,
    defaultPath: () => '/accounts',
    routePath: '/accounts',
  },
  {
    mode: 'pension',
    simpleMenu: true,
    chatPurpose: 'Pension forecast: projected retirement income and pot size.',
    routeSegment: 'pension',
    section: 'user',
    menuCategory: 'goals',
    priority: 107,
    defaultPath: () => '/pension/forecast',
  },
  {
    // The Tax & Cash page: Allowances and Tax Harvest tabs here, Cash Drag
    // tab at /cash-drag.
    mode: 'taxtools',
    simpleMenu: true,
    chatPurpose:
      'Tax & Cash: ISA and pension allowances, with Tax Harvest (?tab=harvest) and Cash Drag tabs.',
    menuLabelKey: 'taxAndCash',
    routeSegment: 'tax-tools',
    section: 'user',
    menuCategory: 'goals',
    priority: 108,
    defaultPath: () => '/tax-tools',
  },
  {
    mode: 'trade-compliance',
    chatPurpose:
      'Trading compliance: holding-period and trade-limit warnings and checked trades for an account holder.',
    chatParams: ['owner'],
    routeSegment: 'trade-compliance',
    section: 'user',
    menuCategory: 'goals',
    priority: 110,
    defaultPath: () => '/trade-compliance',
    routePath: '/trade-compliance/:owner?',
    lazyComponent: lazyPage(() => import('../pages/TradingCompliance')),
  },
  {
    // Internal operations console (login override, data explorer, logs,
    // config, Telegram messaging, ...). It is `section: 'support'` like the
    // other operations routes (timeseries, instrumentadmin, dataadmin,
    // dataquality, dataexplorer) and shares their 'operations' menuCategory,
    // so it is listed with them in the Admin dropdown (admins only), never in
    // the Settings/preferences menu (#7226). It stays deep-linkable at
    // /support.
    mode: 'support',
    chatPurpose:
      'Admin configuration console: login override, logs, config and messaging.',
    routeSegment: 'support',
    section: 'support',
    menuCategory: 'operations',
    priority: 110,
    defaultPath: () => '/support',
    routePath: '/support',
    lazyComponent: lazyPage(() => import('../pages/Support')),
  },
  {
    // Real end-user help: what each main page does, a link to the metrics
    // glossary, and how to report a problem. Replaces the operations
    // console as the "Support" entry in the Settings menu (#7226).
    mode: 'help',
    simpleMenu: true,
    chatPurpose:
      'Help: what each page does, the metrics glossary and how to report a problem.',
    routeSegment: 'help',
    section: 'user',
    menuCategory: 'preferences',
    priority: 106,
    defaultPath: () => '/help',
    routePath: '/help',
    lazyComponent: lazyPage(() => import('../pages/Help')),
  },
  {
    mode: 'scenario',
    chatPurpose:
      'Scenario tester: apply a market shock and see the portfolio impact.',
    routeSegment: 'scenario',
    section: 'user',
    menuCategory: 'insights',
    priority: 120,
    defaultPath: () => '/scenario',
  },
  {
    // 'standalone' section: this page is not part of the main user/support
    // menu structure (see getMenuEntries), it's only reachable by direct
    // navigation to routePath. It still needs routePath + lazyComponent so
    // standalonePageRoutes below picks it up and mounts it as a <Route>.
    mode: 'virtual',
    routeSegment: 'virtual',
    section: 'standalone',
    priority: 130,
    defaultPath: () => '/virtual',
    routePath: '/virtual',
    lazyComponent: lazyPage(() => import('../pages/VirtualPortfolio')),
  },
  {
    mode: 'research',
    chatPurpose:
      'Instrument detail: price history, fundamentals and news for one ticker.',
    chatParams: ['ticker'],
    routeSegment: 'research',
    section: 'user',
    menuCategory: 'insights',
    // The header search opens /research/:ticker, so a menu item that only
    // led to the same search box is redundant (#12034).
    hideFromMenu: true,
    priority: 140,
    defaultPath: () => '/research',
  },
  {
    // Every scheduled job and AI agent: last run, history, Run now and
    // settings (#10477). Run now / settings are admin-only server-side.
    mode: 'bots',
    chatPurpose:
      'Scheduled jobs and AI agents: last run, history, run now and settings.',
    routeSegment: 'bots',
    section: 'user',
    menuCategory: 'insights',
    priority: 141,
    defaultPath: () => '/bots',
    routePath: '/bots',
    lazyComponent: lazyPage(() => import('../pages/Bots')),
  },
  {
    // Also 'standalone': reachable pre-login from the sign-in screen, so it
    // must not depend on anything in the authenticated user/support menus.
    mode: 'createaccount',
    routeSegment: 'create-account',
    section: 'standalone',
    priority: 150,
    defaultPath: () => '/create-account',
    routePath: '/create-account',
    lazyComponent: lazyPage(() => import('../pages/CreateAccountPage')),
  },
];

// Build-time frontend plugins (#6836) append their pages after the free
// entries; the public build has none, so this is FREE_ROUTE_REGISTRY as-is.
// A plugin page reusing a free mode or route segment throws here.
assertNoCollisions(
  FREE_ROUTE_REGISTRY.flatMap((entry) =>
    entry.routeSegment ? [entry.mode, entry.routeSegment] : [entry.mode]
  )
);

// Plugin modes are deliberately outside the free `Mode` union (the whole
// point is that free code never names them), so they are cast in here.
export const ROUTE_REGISTRY: RouteRegistryEntry[] = [
  ...FREE_ROUTE_REGISTRY,
  ...(pluginPages as readonly RouteRegistryEntry[]),
];

export const pageManifest = ROUTE_REGISTRY;
export const PAGE_MANIFEST = ROUTE_REGISTRY;

export const pageManifestByMode = Object.fromEntries(
  ROUTE_REGISTRY.map((route) => [route.mode, route])
) as Record<Mode, RouteRegistryEntry>;

export const pageManifestBySegment = new Map(
  ROUTE_REGISTRY.filter((route) => route.routeSegment !== null).map(
    (route) => [route.routeSegment, route] as const
  )
);

export const MENU_CATEGORY_ORDER: Record<MenuSection, readonly MenuCategory[]> =
  {
    user: ['dashboard', 'insights', 'goals', 'preferences'],
    // Listed after the user categories, for the deployment admin only.
    support: ['operations'],
  };

export const menuCategories = {
  user: MENU_CATEGORY_ORDER.user.map((category) => ({
    id: category,
    titleKey: category,
  })),
  support: MENU_CATEGORY_ORDER.support.map((category) => ({
    id: category,
    titleKey: category,
  })),
} as const;

export function getPageManifestEntry(
  mode: Mode
): RouteRegistryEntry | undefined {
  return pageManifestByMode[mode];
}

/** Old first path segments that still resolve, mapped to their current one. */
export const LEGACY_SEGMENTS: Readonly<Record<string, string>> = {
  rebalance: 'strategy',
  settings: 'trading-rules',
  // The warnings page is now part of the Checks tab (#12004).
  compliance: 'trade-compliance',
};

// Share links copied from the custom query when it lived on /screener carry
// these params; the Screener itself never reads them (#9853).
const CUSTOM_QUERY_PARAMS = ['start', 'end', 'owners', 'tickers', 'metrics'];

// The classic Trail page is gone (#12194); its URL lands on the Dashboard.
// The group query is explicit so Family MVP does not treat it as a bare '/'.
const RETIRED_TO_DASHBOARD = 'trail';

/** The current path for a legacy URL (query string kept), or null. */
export function legacyRedirectPath(pathname: string, search = ''): string | null {
  const segments = pathname.split('/').filter(Boolean);
  if (segments[0] === RETIRED_TO_DASHBOARD) {
    return `/?group=${DEFAULT_GROUP_SLUG}`;
  }
  if (segments.length === 1 && segments[0] === 'screener') {
    const params = new URLSearchParams(search);
    if (CUSTOM_QUERY_PARAMS.some((key) => params.has(key))) {
      return `/query${search}`;
    }
  }
  // The diagnostics page is now a section of the Over time tab (#12205).
  if (segments.length === 3 && segments[0] === 'performance' && segments[2] === 'diagnostics') {
    return `/performance/${segments[1]}${search}#diagnostics`;
  }
  // The return comparison is now part of the Over time tab (#12205).
  if (segments.length === 2 && segments[0] === 'returns' && segments[1] === 'compare') {
    const owner = new URLSearchParams(search).get('owner');
    return owner ? `/performance/${encodePathSegment(owner)}` : '/performance';
  }
  const replacement = segments[0] ? LEGACY_SEGMENTS[segments[0]] : undefined;
  if (!replacement) return null;
  return `/${[replacement, ...segments.slice(1)].join('/')}${search}`;
}

export function deriveRouteFromPathname(pathname: string): DerivedRoute {
  const segments = pathname.split('/').filter(Boolean);
  const [first, slug = ''] = segments;

  if (!first || first === RETIRED_TO_DASHBOARD) {
    return { mode: 'group', routeSegment: null, slug: '' };
  }

  if (first === 'input') {
    return { mode: 'transactions', routeSegment: 'transactions', slug };
  }

  // Resolves to the tab it redirects to (see legacyRedirectPath), so the app
  // does not treat the unknown URL as a missing page first (#12205).
  if (first === 'returns' && slug === 'compare') {
    return { mode: 'performance', routeSegment: 'performance', slug: '' };
  }

  const matchedRoute = pageManifestBySegment.get(LEGACY_SEGMENTS[first] ?? first);
  if (!matchedRoute) {
    // No fallback page: a mistyped or stale URL must say so (#12200).
    return { mode: 'group', routeSegment: null, slug: slug || first, notFound: true };
  }

  return {
    mode: matchedRoute.mode,
    routeSegment: matchedRoute.routeSegment,
    slug,
  };
}

/** Whether the first path segment matches no page and no legacy redirect. */
export function isUnknownRoute(pathname: string): boolean {
  return deriveRouteFromPathname(pathname).notFound === true;
}

export function deriveModeFromPathname(pathname: string): Mode {
  return deriveRouteFromPathname(pathname).mode;
}

export function deriveModeFromLocation(pathname: string, _search: string): Mode {
  const pathnameMode = deriveModeFromPathname(pathname);
  if (pathnameMode !== 'group') return pathnameMode;
  return 'group';
}

export function deriveBootstrapMode(
  pathname: string,
  state: 'loading' | 'config-error' | 'auth'
): Mode | 'loading' {
  return state === 'loading' ? 'loading' : deriveModeFromPathname(pathname);
}

export function buildPathForMode(
  mode: Mode,
  context: RoutePathContext = {}
): string {
  return pageManifestByMode[mode].defaultPath(context);
}

export function pathForMode(
  mode: Mode,
  context: RoutePathContext = {}
): string {
  return buildPathForMode(mode, context);
}

export function isModeEnabled(
  mode: Mode,
  tabs: TabsConfig,
  disabledTabs?: readonly string[]
): boolean {
  return tabs[mode] !== false && !disabledTabs?.includes(mode);
}

/**
 * Whether the advanced-analytics standalone routes (the /metrics-explained
 * glossary) are mounted. It
 * piggybacks on the `scenario` tab (see the route tree in main.tsx), so any
 * link to them -- e.g. the Help page's glossary link (#7476) -- must check
 * this rather than assume the route exists.
 */
export function isAdvancedAnalyticsEnabled(
  tabs: TabsConfig,
  disabledTabs?: readonly string[]
): boolean {
  return isModeEnabled('scenario', tabs, disabledTabs);
}

// A merged tab has its own menu item only while its host page is disabled; it
// follows the host's place in the simple menu.
function isInSimpleMenu(entry: RouteRegistryEntry): boolean {
  if (entry.simpleMenu) return true;
  if (!entry.menuMergedInto) return false;
  return Boolean(pageManifestByMode[entry.menuMergedInto]?.simpleMenu);
}

/**
 * Nav entries for a section, in menu order. `view` narrows only the user menu
 * (the admin menu is always whole) and defaults to every page, so Help and the
 * chat assistant keep listing the advanced ones.
 */
export function getMenuEntries(
  section: MenuSection,
  view: MenuView = 'advanced'
): Array<RouteRegistryEntry & { menuCategory: MenuCategory }> {
  return ROUTE_REGISTRY.filter(
    (entry) =>
      entry.section === section &&
      Boolean(entry.menuCategory) &&
      !entry.hideFromMenu &&
      (view === 'advanced' || section === 'support' || isInSimpleMenu(entry))
  ).sort(
    (left, right) => (left.priority ?? 0) - (right.priority ?? 0)
  ) as Array<RouteRegistryEntry & { menuCategory: MenuCategory }>;
}

export function validatePageManifest() {
  const duplicateModes = new Set<string>();
  const duplicateSegments = new Set<string>();
  const seenModes = new Set<string>();
  const seenSegments = new Set<string>();

  for (const entry of ROUTE_REGISTRY) {
    if (seenModes.has(entry.mode)) duplicateModes.add(entry.mode);
    seenModes.add(entry.mode);

    if (entry.routeSegment) {
      if (seenSegments.has(entry.routeSegment))
        duplicateSegments.add(entry.routeSegment);
      seenSegments.add(entry.routeSegment);
    }
  }

  return {
    duplicateModes: [...duplicateModes],
    duplicateSegments: [...duplicateSegments],
  };
}

// Entries actually mounted as React Router <Route>s, independent of `section`.
// `section: 'standalone'` marks a route as outside the main menu structure,
// but it's routePath + lazyComponent together (not section) that decide
// whether an entry ends up here — see the `alerts` entry above for the one
// 'standalone' entry that's deliberately excluded.
export const standalonePageRoutes = ROUTE_REGISTRY.filter((entry) =>
  Boolean(entry.routePath && entry.lazyComponent)
) as Array<
  RouteRegistryEntry & {
    routePath: string;
    lazyComponent: LazyExoticComponent<ComponentType>;
  }
>;

/**
 * Routes mounted via standalonePageRoutes that must NOT get the shared
 * AppHeader wrapper: /alert-settings already renders AppHeader itself (with
 * the price-refresh timestamp), /create-account is a public pre-login route
 * that stays chrome-free, and /plot/* is the gamified skin, which supplies
 * its own full-screen HUD. /support DOES get the shared AppHeader (#7226):
 * it's reachable pre-login (see main.tsx's isPublicSupportRoute) but that is
 * no reason to strand whoever lands there without navigation (#6725 added
 * the exclusion; #7226 restores it once the menu no longer surfaces the
 * operations console to end users).
 */
export const STANDALONE_ROUTES_WITHOUT_APP_HEADER = new Set([
  '/alert-settings',
  '/create-account',
  // Plot mode renders its own full-screen HUD (with a "Classic view" link
  // back), so the shared nav chrome would sit awkwardly on top of it.
  '/plot/*',
]);

export function standaloneRouteNeedsChrome(routePath: string | undefined): boolean {
  return Boolean(routePath && !STANDALONE_ROUTES_WITHOUT_APP_HEADER.has(routePath));
}

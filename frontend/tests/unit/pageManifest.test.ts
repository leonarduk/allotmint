import { describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { MODES } from '@/modes';
import {
  buildPathForMode,
  deriveBootstrapMode,
  deriveModeFromPathname,
  deriveModeFromLocation,
  deriveRouteFromPathname,
  isUnknownRoute,
  getMenuEntries,
  legacyRedirectPath,
  menuCategories,
  pageManifest,
  pageManifestByMode,
  pathForMode,
  readRouteScopeQuery,
  standalonePageRoutes,
  standaloneRouteNeedsChrome,
  validatePageManifest,
} from '@/pageManifest';

const menuCategoryIds = new Set([
  ...menuCategories.user.map((category) => category.id),
  ...menuCategories.support.map((category) => category.id),
]);

describe('page manifest', () => {
  it('defines one manifest entry for every mode with no duplicate modes or segments', () => {
    expect(pageManifest.map((page) => page.mode).sort()).toEqual([...MODES].sort());

    const validation = validatePageManifest();
    expect(validation.duplicateModes).toEqual([]);
    expect(validation.duplicateSegments).toEqual([]);
  });

  it('keeps route segments unique and derives an identical mode from the runtime (App.tsx), bootstrap (main.tsx), and route-detail helpers for every registered route', () => {
    const seenSegments = new Set<string>();

    for (const page of pageManifest) {
      if (page.routeSegment === null) {
        expect(deriveRouteFromPathname('/')).toEqual({
          mode: page.mode,
          routeSegment: null,
          slug: '',
        });
        continue;
      }

      expect(seenSegments.has(page.routeSegment)).toBe(false);
      seenSegments.add(page.routeSegment);

      const pathname = `/${page.routeSegment}/example-slug`;
      const derivedRoute = deriveRouteFromPathname(pathname);
      expect(derivedRoute.mode).toBe(page.mode);
      expect(derivedRoute.routeSegment).toBe(page.routeSegment);
      expect(deriveModeFromPathname(pathname)).toBe(page.mode);
      expect(deriveBootstrapMode(pathname, 'auth')).toBe(page.mode);
      expect(deriveBootstrapMode(pathname, 'config-error')).toBe(page.mode);
      expect(deriveBootstrapMode(pathname, 'loading')).toBe('loading');
    }

    // Unknown segments are flagged not-found, never mapped to another page (#12200).
    expect(deriveRouteFromPathname('/totally-unknown').notFound).toBe(true);
    expect(isUnknownRoute('/totally-unknown')).toBe(true);
    // Ticker-like slugs no longer fall through to Movers.
    expect(isUnknownRoute('/MSFT')).toBe(true);
    expect(isUnknownRoute('/movers')).toBe(false);
    expect(isUnknownRoute('/rebalance')).toBe(false);
    expect(isUnknownRoute('/')).toBe(false);

    // The default group slug still gets an explicit `group` query param (not
    // a bare '/') so it never collides with the Family MVP entry-path
    // redirect, which treats '/' with no query as "go to the entry page" (#5075).
    expect(buildPathForMode('group', { group: 'all' })).toBe('/?group=all');
    expect(buildPathForMode('group', { group: 'kids' })).toBe('/?group=kids');
    expect(buildPathForMode('owner', { owner: 'alex' })).toBe('/?owner=alex');
    expect(buildPathForMode('owner', { owner: 'Alex Smith' })).toBe(
      '/?owner=Alex%20Smith'
    );
    expect(buildPathForMode('transactions')).toBe('/transactions');
    expect(buildPathForMode('pension')).toBe('/pension/forecast');
  });

  it('scopes the performance default path to owner, then group, then unscoped (#7228)', () => {
    // Owner scope wins whenever an owner is selected -- this preserves the
    // path-segment form (and with it /performance/:owner/diagnostics)
    // exactly as it worked before group scope existed.
    expect(buildPathForMode('performance', { owner: 'alice' })).toBe(
      '/performance/alice'
    );

    // No owner selected but a group is (e.g. navigating the Performance nav
    // link while viewing the merged household Dashboard, where
    // selectedOwner is '' and selectedGroup defaults to 'all'): this is a
    // DELIBERATE choice to land on the household's combined performance
    // rather than silently narrowing to "my own" performance, matching the
    // Dashboard's own group-first default (`/?group=all`). Before #7228 this
    // returned a bare '/performance', which the owner-root redirect then
    // forced onto the signed-in user's own performance -- so this is an
    // intentional behaviour change, not an oversight.
    expect(buildPathForMode('performance', { group: 'all' })).toBe(
      '/performance?group=all'
    );
    expect(buildPathForMode('performance', { group: 'adults' })).toBe(
      '/performance?group=adults'
    );

    // Both present: owner still wins (e.g. a stale selectedGroup left over
    // from browsing another group-scoped mode must not hijack an explicit
    // owner selection).
    expect(
      buildPathForMode('performance', { owner: 'alice', group: 'all' })
    ).toBe('/performance/alice');

    // Neither present: falls through to the bare route, which the
    // owner-root redirect (getOwnerRootRedirectPath) then resolves once
    // owners have loaded.
    expect(buildPathForMode('performance')).toBe('/performance');
  });

  it('keeps menu metadata and default paths consistent for navigable pages', () => {
    for (const page of pageManifest) {
      if (page.section === 'standalone' && !page.menuCategory) {
        continue;
      }

      if (page.menuCategory) {
        expect(menuCategoryIds.has(page.menuCategory)).toBe(true);
      }

      const defaultPath = pathForMode(page.mode, {
        selectedGroup: 'income',
        selectedOwner: 'alice',
      });
      expect(defaultPath.startsWith('/')).toBe(true);

      if (
        page.routeSegment !== null &&
        page.mode !== 'group' &&
        page.mode !== 'owner'
      ) {
        expect(defaultPath).toContain(page.routeSegment);
      }
    }
  });

  it('keeps standalone lazy routes wired through the manifest', () => {
    expect(standalonePageRoutes.length).toBeGreaterThan(0);

    for (const route of standalonePageRoutes) {
      expect(route.routePath).toBeTruthy();
      expect(route.lazyComponent).toBeTruthy();
      expect(pageManifestByMode[route.mode]).toBe(route);
    }
  });

  it('reads bookmarkable owner and account scope from the root URL', () => {
    expect(readRouteScopeQuery('?group=all&owner=Steve%20Smith&account=isa')).toEqual({
      group: 'all',
      owner: 'Steve Smith',
      account: 'isa',
    });
    expect(deriveModeFromLocation('/', '?owner=Steve%20Smith')).toBe('group');
    expect(deriveModeFromLocation('/', '?account=isa')).toBe('group');
    expect(
      deriveModeFromLocation('/portfolio/steve', '?account=isa')
    ).toBe('owner');
    // A conflicting `?owner=` query must not override pathname-mode routing:
    // /portfolio/:owner stays in 'owner' mode regardless of the query string.
    expect(
      deriveModeFromLocation('/portfolio/steve', '?owner=other')
    ).toBe('owner');
  });

  it('keeps the owner registry entry while making root query scope canonical', () => {
    expect(pageManifestByMode.owner.routeSegment).toBe('portfolio');
    expect(buildPathForMode('owner', { owner: 'Steve Smith' })).toBe(
      '/?owner=Steve%20Smith'
    );

    expect(deriveModeFromLocation('/', '?owner=steve&account=isa')).toBe(
      'group'
    );
    expect(deriveModeFromLocation('/portfolio/steve', '?account=isa')).toBe(
      'owner'
    );
    expect(readRouteScopeQuery('?owner=steve&account=isa')).toEqual({
      group: null,
      owner: 'steve',
      account: 'isa',
    });
  });

  it('hides the owner mode from the nav menu while keeping it routable (#6716)', () => {
    // The merged dashboard already exposes the owner-scoped view (with
    // import/reconcile/export) via its owner tabs, so 'Portfolio' must not
    // appear as a duplicate menu entry...
    expect(getMenuEntries('user').some((entry) => entry.mode === 'owner')).toBe(
      false
    );
    // ...but the registry entry stays so deep links and redirects keep
    // working: /portfolio/:owner -> /?owner=X and buildPathForMode('owner').
    expect(pageManifestByMode.owner.routeSegment).toBe('portfolio');
    expect(buildPathForMode('owner', { owner: 'Steve Smith' })).toBe(
      '/?owner=Steve%20Smith'
    );
  });

  it('wraps standalone routes in AppHeader except a small excluded set (#6725, #7226)', () => {
    // Every standalone-routed page gets nav chrome when mounted directly...
    expect(standaloneRouteNeedsChrome('/data-quality')).toBe(true);
    expect(standaloneRouteNeedsChrome('/data-explorer')).toBe(true);
    expect(standaloneRouteNeedsChrome('/trade-compliance')).toBe(true);
    expect(standaloneRouteNeedsChrome('/virtual')).toBe(true);
    expect(standaloneRouteNeedsChrome('/help')).toBe(true);
    // /support now gets the shared AppHeader too (#7226): it's reachable
    // pre-login, but that's no reason to strand whoever lands there without
    // navigation.
    expect(standaloneRouteNeedsChrome('/support')).toBe(true);
    // ...except /alert-settings (self-renders AppHeader with lastRefresh)
    // and /create-account, the public pre-login route that must stay
    // chrome-free.
    expect(standaloneRouteNeedsChrome('/alert-settings')).toBe(false);
    expect(standaloneRouteNeedsChrome('/create-account')).toBe(false);
    // A route with no path (never mounted standalone) is not chrome-bearing.
    expect(standaloneRouteNeedsChrome(undefined)).toBe(false);
  });

  it('keeps the operations console out of the end-user menu and gives Help its place instead (#7226)', () => {
    // Support is section: 'support' like its operations siblings and now
    // shares their 'operations' menuCategory, so getMenuEntries('user')
    // never returns it and it only ever shows up alongside Data Admin /
    // Data Quality / Timeseries in getMenuEntries('support').
    expect(pageManifestByMode.support.section).toBe('support');
    expect(pageManifestByMode.support.menuCategory).toBe('operations');
    expect(
      getMenuEntries('user').some((entry) => entry.mode === 'support')
    ).toBe(false);
    expect(
      getMenuEntries('support').some((entry) => entry.mode === 'support')
    ).toBe(true);
    // Deep link stays intact for whoever retains access.
    expect(buildPathForMode('support')).toBe('/support');

    // A real, end-user-facing Help entry takes its old spot in Settings.
    expect(pageManifestByMode.help.section).toBe('user');
    expect(pageManifestByMode.help.menuCategory).toBe('preferences');
    expect(
      getMenuEntries('user').some((entry) => entry.mode === 'help')
    ).toBe(true);
    expect(buildPathForMode('help')).toBe('/help');
  });

  it('keeps Instrument Research routable but out of the menu (#12034)', () => {
    expect(getMenuEntries('user').map((entry) => entry.mode)).not.toContain(
      'research'
    );
    expect(buildPathForMode('research')).toBe('/research');
    expect(deriveModeFromPathname('/research')).toBe('research');
    expect(deriveModeFromPathname('/research/VWRL.L')).toBe('research');
  });

  it('lists the Bots page in the Insights menu (#10477)', () => {
    expect(pageManifestByMode.bots.section).toBe('user');
    expect(pageManifestByMode.bots.menuCategory).toBe('insights');
    const insights = getMenuEntries('user')
      .filter((entry) => entry.menuCategory === 'insights')
      .map((entry) => entry.mode);
    expect(insights).toContain('bots');
    expect(buildPathForMode('bots')).toBe('/bots');
    expect(deriveModeFromPathname('/bots')).toBe('bots');
  });

  it('keeps Cash Drag a Planning tab of Tax & Cash (#12035)', () => {
    expect(pageManifestByMode.cashdrag.menuCategory).toBe('goals');
    expect(pageManifestByMode.cashdrag.menuMergedInto).toBe('taxtools');
    expect(pageManifestByMode.taxtools.menuCategory).toBe('goals');
    expect(pageManifestByMode.taxtools.menuLabelKey).toBe('taxAndCash');
    expect(getMenuEntries('user').map((entry) => entry.mode)).toContain(
      'cashdrag'
    );
    expect(buildPathForMode('cashdrag')).toBe('/cash-drag');
    expect(deriveModeFromPathname('/cash-drag')).toBe('cashdrag');
  });

  it('names Trading Rules consistently and groups it with Trade Compliance (#11696)', () => {
    expect(buildPathForMode('settings')).toBe('/trading-rules');
    expect(deriveModeFromPathname('/trading-rules')).toBe('settings');
    expect(deriveModeFromPathname('/settings')).toBe('settings');
    expect(legacyRedirectPath('/settings', '?owner=alex')).toBe(
      '/trading-rules?owner=alex',
    );
    expect(pageManifestByMode.settings.menuCategory).toBe('goals');
    expect(pageManifestByMode['trade-compliance'].menuCategory).toBe('goals');
    expect(i18n.t('app.modes.settings')).toBe('Trading Rules');
    expect(i18n.t('app.modes.research')).toBe(i18n.t('app.research'));
    expect(i18n.t('app.modes.instrument')).toBe('Instruments');
  });

  it('serves the Strategy page at /strategy and keeps /rebalance working (#9653)', () => {
    expect(buildPathForMode('rebalance')).toBe('/strategy');
    expect(deriveModeFromPathname('/strategy')).toBe('rebalance');
    expect(deriveModeFromPathname('/rebalance')).toBe('rebalance');
    expect(legacyRedirectPath('/rebalance', '?owner=alex')).toBe(
      '/strategy?owner=alex'
    );
    expect(legacyRedirectPath('/strategy')).toBeNull();
    // The diagnostics page became a section of the Over time tab (#12205).
    expect(legacyRedirectPath('/performance/alex/diagnostics')).toBe(
      '/performance/alex#diagnostics',
    );
    expect(legacyRedirectPath('/performance/a%20b/diagnostics', '?days=30')).toBe(
      '/performance/a%20b?days=30#diagnostics',
    );
    // The return comparison moved to the Over time tab (#12205).
    expect(legacyRedirectPath('/returns/compare', '?owner=alex')).toBe(
      '/performance/alex',
    );
    expect(legacyRedirectPath('/returns/compare', '?owner=a%20b')).toBe(
      '/performance/a%20b',
    );
    expect(legacyRedirectPath('/returns/compare')).toBe('/performance');
    // It must not fall through to the unknown-page default (/movers).
    expect(deriveModeFromPathname('/returns/compare')).toBe('performance');
    expect(legacyRedirectPath('/')).toBeNull();
  });

  it('sends the retired /trail URL to the Dashboard (#12194)', () => {
    expect(legacyRedirectPath('/trail')).toBe('/?group=all');
    expect(deriveModeFromPathname('/trail')).toBe('group');
  });

  it('folds the Screener into the Ideas menu item (#9852)', () => {
    expect(pageManifestByMode.screener.menuMergedInto).toBe('trading');
    expect(pageManifestByMode.watchlist.menuMergedInto).toBe('trading');
    expect(pageManifestByMode.trading.menuLabelKey).toBe('ideas');
    expect(buildPathForMode('trading')).toBe('/trading');
    expect(buildPathForMode('screener')).toBe('/screener');
  });

  it('folds Movers into the Markets menu item', () => {
    expect(pageManifestByMode.movers.menuMergedInto).toBe('market');
    expect(pageManifestByMode.market.menuLabelKey).toBe('markets');
    expect(buildPathForMode('market')).toBe('/market');
    expect(buildPathForMode('movers')).toBe('/movers');
  });

  it('serves the custom query at /query and forwards old /screener query links (#9853)', () => {
    expect(buildPathForMode('query')).toBe('/query');
    expect(deriveModeFromPathname('/query')).toBe('query');
    expect(
      legacyRedirectPath('/screener', '?start=2025-10-06&owners=steve')
    ).toBe('/query?start=2025-10-06&owners=steve');
    expect(legacyRedirectPath('/screener', '?metrics=gain_gbp')).toBe(
      '/query?metrics=gain_gbp'
    );
    expect(legacyRedirectPath('/screener')).toBeNull();
    expect(legacyRedirectPath('/screener', '?foo=bar')).toBeNull();
  });

  // Change these lists only with a product decision: they are what a new
  // user's menu shows (#12077).
  it('pins which pages are in the simple menu', () => {
    const simple = getMenuEntries('user', 'simple');

    expect(
      simple.filter((entry) => !entry.menuMergedInto).map((entry) => entry.mode)
    ).toEqual([
      'group',
      'market',
      'performance',
      'allocation',
      'help',
      'pension',
      'taxtools',
      'accounts',
    ]);
    // Tabs of those pages: listed on their own only if the page is disabled.
    expect(
      simple.filter((entry) => entry.menuMergedInto).map((entry) => entry.mode)
    ).toEqual([
      'instrument',
      'movers',
      'transactions',
      'dividends',
      'riskreturn',
      'tradingcosts',
      'rebalance',
      'cashdrag',
    ]);
  });

  it('never narrows the admin menu', () => {
    expect(getMenuEntries('support', 'simple')).toEqual(
      getMenuEntries('support')
    );
  });

  it('lists every menu page, simple ones included, in the advanced menu', () => {
    const advanced = getMenuEntries('user', 'advanced');

    expect(advanced).toEqual(getMenuEntries('user'));
    expect(advanced).toEqual(
      expect.arrayContaining(getMenuEntries('user', 'simple'))
    );
    expect(advanced.map((entry) => entry.mode)).toEqual(
      expect.arrayContaining(['market', 'trading', 'scenario', 'bots'])
    );
  });
});

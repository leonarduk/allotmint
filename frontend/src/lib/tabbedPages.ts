import type { TabsConfig } from '../ConfigContext';
import type { Mode } from '../modes';
import { getPageManifestEntry, isModeEnabled } from '../pageManifest';

/**
 * Each tab of the tabbed pages: the mode whose menu entry hosts it, and the
 * translation key of the tab's name (#12053).
 */
const TABS: Partial<Record<Mode, { host: Mode; tabKey: string }>> = {
  performance: { host: 'performance', tabKey: 'portfolioPerformance.tabs.overTime' },
  riskreturn: { host: 'performance', tabKey: 'portfolioPerformance.tabs.risk' },
  instrument: { host: 'performance', tabKey: 'portfolioPerformance.tabs.sectors' },
  dividends: { host: 'performance', tabKey: 'portfolioPerformance.tabs.dividends' },
  tradingcosts: { host: 'performance', tabKey: 'portfolioPerformance.tabs.costs' },
  allocation: { host: 'allocation', tabKey: 'assetMix.tabs.current' },
  rebalance: { host: 'allocation', tabKey: 'assetMix.tabs.target' },
  transactions: { host: 'allocation', tabKey: 'assetMix.tabs.transactions' },
  market: { host: 'market', tabKey: 'markets.tabs.overview' },
  movers: { host: 'market', tabKey: 'markets.tabs.movers' },
  trading: { host: 'trading', tabKey: 'ideas.tabs.signals' },
  screener: { host: 'trading', tabKey: 'ideas.tabs.screen' },
  watchlist: { host: 'trading', tabKey: 'ideas.tabs.watchlist' },
  taxtools: { host: 'taxtools', tabKey: 'taxAndCash.tabs.allowances' },
  cashdrag: { host: 'taxtools', tabKey: 'taxAndCash.tabs.cashDrag' },
  'trade-compliance': {
    host: 'trade-compliance',
    tabKey: 'tradingCompliance.tabs.checks',
  },
  settings: { host: 'trade-compliance', tabKey: 'tradingCompliance.tabs.rules' },
  alerts: { host: 'alerts', tabKey: 'alerts.tabs.recent' },
  alertsettings: { host: 'alerts', tabKey: 'alerts.tabs.settings' },
};

/**
 * The menu entry and tab a mode shows, as translation keys, or null for a page
 * without tabs. Like the menu, a tab whose host page is turned off goes by its
 * own menu entry.
 */
export function tabbedPage(
  mode: Mode,
  search: string,
  tabs: TabsConfig,
  disabledTabs?: readonly string[]
): { menuKey: string; tabKey: string } | null {
  const entry = TABS[mode];
  if (!entry) return null;
  const menuMode = isModeEnabled(entry.host, tabs, disabledTabs)
    ? entry.host
    : mode;
  const menuLabel = getPageManifestEntry(menuMode)?.menuLabelKey ?? menuMode;
  // Tax harvest shares the allowances mode, told apart by the query string.
  const isHarvest =
    mode === 'taxtools' && new URLSearchParams(search).get('tab') === 'harvest';
  return {
    menuKey: `app.modes.${menuLabel}`,
    tabKey: isHarvest ? 'taxAndCash.tabs.harvest' : entry.tabKey,
  };
}

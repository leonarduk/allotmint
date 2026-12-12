// Shared "what each page does" copy (#7434). The Help page renders the full
// list; the dashboard's first-run banner (#7827) reuses a few entries so the
// two never drift apart.
import { isModeEnabled } from '../pageManifest';
import { getMenuEntries } from '../routes/registry';
import type { Mode } from '../modes';
import type { TabsConfig } from '../ConfigContext';

export interface HelpCopy {
  // The registry mode gating this page (frontend/src/routes/registry.ts).
  // Entries are filtered through isModeEnabled() below so a deployment that
  // disables a tab (e.g. this repo's own config.yaml disables transactions/
  // reports/taxtools) never shows a dead link here (#7226).
  mode: Mode;
  titleKey: string;
  titleDefault: string;
  descriptionKey: string;
  descriptionDefault: string;
}

export const HELP_COPY: HelpCopy[] = [
  {
    mode: 'group',
    // Not app.modes.group ("Overview") -- this page is titled "Dashboard" in
    // its own right, so it needs a dedicated key rather than one that
    // already resolves to different text.
    titleKey: 'help.pages.dashboardTitle',
    titleDefault: 'Dashboard',
    descriptionKey: 'help.pages.group',
    descriptionDefault:
      'The main overview: combined holdings, values and allocation across the account holders in the selected group.',
  },
  {
    mode: 'market',
    titleKey: 'help.pages.marketsOverviewTitle',
    titleDefault: 'Markets: Overview',
    descriptionKey: 'help.pages.market',
    descriptionDefault:
      'Market-wide indices, sectors and headlines. Its Your movers tab shows price moves among your holdings and watchlists.',
  },
  {
    mode: 'movers',
    titleKey: 'help.pages.marketsMoversTitle',
    titleDefault: 'Markets: Your movers',
    descriptionKey: 'help.pages.movers',
    descriptionDefault:
      'The instruments in your portfolios that moved the most, up or down.',
  },
  {
    mode: 'instrument',
    titleKey: 'app.modes.instrument',
    titleDefault: 'Instruments',
    descriptionKey: 'help.pages.instrument',
    descriptionDefault: 'Every holding grouped by sector, with totals and returns over several periods.',
  },
  {
    mode: 'performance',
    titleKey: 'app.modes.portfolioperformance',
    titleDefault: 'Portfolio performance',
    descriptionKey: 'help.pages.performance',
    descriptionDefault:
      'How an account holder or the household has done: returns over time against a benchmark, return against volatility, performance by sector, dividend income and trading costs, on five tabs.',
  },
  {
    mode: 'transactions',
    titleKey: 'help.pages.assetMixTransactionsTitle',
    titleDefault: 'Asset Mix: Transactions',
    descriptionKey: 'help.pages.transactions',
    descriptionDefault:
      'Record buys, sells and other transactions, or import them from a CSV.',
  },
  {
    mode: 'dividends',
    titleKey: 'app.modes.dividends',
    titleDefault: 'Dividends',
    descriptionKey: 'help.pages.dividends',
    descriptionDefault:
      'Dividend income received, by tax year, year or month and by holding, with a trailing-12-month total.',
  },
  {
    mode: 'riskreturn',
    titleKey: 'app.modes.riskreturn',
    titleDefault: 'Returns vs Volatility',
    descriptionKey: 'help.pages.riskreturn',
    descriptionDefault:
      'Each account, account holder and the whole portfolio plotted by return against volatility, alongside market indices you can add or remove.',
  },
  {
    mode: 'tradingcosts',
    titleKey: 'app.modes.tradingcosts',
    titleDefault: 'Trading Costs',
    descriptionKey: 'help.pages.tradingcosts',
    descriptionDefault:
      'What each recorded trade cost, and the same trades priced under other platforms’ published tariffs.',
  },
  {
    mode: 'cashdrag',
    titleKey: 'app.modes.cashdrag',
    titleDefault: 'Cash Drag',
    descriptionKey: 'help.pages.cashdrag',
    descriptionDefault:
      'Idle cash in each account, the rate recorded for it, cited and dated rates its wrapper allows, and the yearly difference. Information and arithmetic only.',
  },
  {
    mode: 'trading',
    titleKey: 'help.pages.signalsTitle',
    titleDefault: 'Ideas: Signals',
    descriptionKey: 'help.pages.trading',
    descriptionDefault:
      'Buy and sell candidates among the instruments you hold, from fixed momentum and risk rules set on the server. Informational, not trade instructions. Its Screen and Watchlist tabs filter lists by fundamentals and track instruments you don’t hold.',
  },
  {
    mode: 'screener',
    titleKey: 'help.pages.screenTitle',
    titleDefault: 'Ideas: Screen',
    descriptionKey: 'help.pages.screener',
    descriptionDefault:
      'Filter any watchlist or list of tickers by fundamentals such as P/E, margins, leverage or dividend yield.',
  },
  {
    mode: 'watchlist',
    titleKey: 'app.modes.watchlist',
    titleDefault: 'Watchlist',
    descriptionKey: 'help.pages.watchlist',
    descriptionDefault: "Track instruments you don't currently hold.",
  },
  {
    mode: 'allocation',
    titleKey: 'help.pages.assetMixCurrentTitle',
    titleDefault: 'Asset Mix: Current',
    descriptionKey: 'help.pages.allocation',
    descriptionDefault:
      'How your holdings are split by asset class, sector and region. Its Target tab compares them with a target allocation and shows drift and rebalancing trades.',
  },
  {
    mode: 'rebalance',
    titleKey: 'help.pages.assetMixTargetTitle',
    titleDefault: 'Asset Mix: Target',
    descriptionKey: 'help.pages.rebalance',
    descriptionDefault:
      'Pick a target allocation from built-in or your own strategies, then see drift and the rebalancing trades to bring your portfolio back toward it.',
  },
  {
    mode: 'reports',
    titleKey: 'app.modes.reports',
    titleDefault: 'Reports',
    descriptionKey: 'help.pages.reports',
    descriptionDefault: 'Generate and download portfolio reports.',
  },
  {
    mode: 'query',
    titleKey: 'app.modes.query',
    titleDefault: 'Custom Query',
    descriptionKey: 'help.pages.query',
    descriptionDefault:
      'Market value or gain for your own holdings over a date range, by account holder and ticker, with save, share and export.',
  },
  {
    mode: 'pension',
    titleKey: 'app.modes.pension',
    titleDefault: 'Pension Forecast',
    descriptionKey: 'help.pages.pension',
    descriptionDefault:
      "Plan retirement for you and a partner: contributions, State and other pensions, a household budget, savings, the order pots are drawn, staged tax-free cash and an optional annuity quote, shown in today's money.",
  },
  {
    mode: 'taxtools',
    titleKey: 'app.modes.taxAndCash',
    titleDefault: 'Tax & Cash',
    descriptionKey: 'help.pages.taxtools',
    descriptionDefault:
      'Check ISA and pension allowance use, and compare planned and recorded pension payments. Its Tax Harvest tab models loss harvesting, and its Cash Drag tab shows what idle cash could earn.',
  },
  {
    mode: 'settings',
    titleKey: 'app.modes.settings',
    titleDefault: 'Trading Rules',
    descriptionKey: 'help.pages.settings',
    descriptionDefault:
      'Trading rules for each account holder: minimum holding period, monthly trade limit and instruments exempt from approval.',
  },
  {
    mode: 'alerts',
    titleKey: 'app.modes.alerts',
    titleDefault: 'Alerts',
    descriptionKey: 'help.pages.alerts',
    descriptionDefault:
      'Recent alerts on your holdings, with the rule behind each. The Settings tab sets the thresholds that raise them.',
  },
  {
    mode: 'alertsettings',
    titleKey: 'app.modes.alertsettings',
    titleDefault: 'Alert Settings',
    descriptionKey: 'help.pages.alertsettings',
    descriptionDefault:
      'Configure the thresholds that trigger portfolio alerts.',
  },
  {
    mode: 'backup',
    titleKey: 'app.modes.backup',
    titleDefault: 'Backup & Restore',
    descriptionKey: 'help.pages.backup',
    descriptionDefault:
      'Download all of your data as one file, and restore it from that file after checking what would change.',
  },
  {
    mode: 'plot',
    titleKey: 'app.modes.plot',
    titleDefault: 'Plot Mode',
    descriptionKey: 'help.pages.plot',
    descriptionDefault:
      'An optional gamified view of your portfolio as a plot of crops, with chores to keep it tidy.',
  },
  {
    mode: 'accounts',
    titleKey: 'app.modes.accounts',
    titleDefault: 'Accounts',
    descriptionKey: 'help.pages.accounts',
    descriptionDefault:
      'Household users, their accounts and each account’s transactions in one place; create new accounts here.',
  },
  {
    mode: 'trade-compliance',
    titleKey: 'app.modes.trade-compliance',
    titleDefault: 'Trading Compliance',
    descriptionKey: 'help.pages.tradeCompliance',
    descriptionDefault:
      "Checks recorded trades against each account holder's trading rules and flags any breaches; the rules and approvals are on its Rules tab.",
  },
  {
    mode: 'scenario',
    titleKey: 'app.modes.scenario',
    titleDefault: 'Scenario Tester',
    descriptionKey: 'help.pages.scenario',
    descriptionDefault:
      'Test how your portfolio would have fared under historical or hypothetical market shocks.',
  },
  {
    mode: 'bots',
    titleKey: 'app.modes.bots',
    titleDefault: 'Bots',
    descriptionKey: 'help.pages.bots',
    descriptionDefault:
      'Every scheduled job and AI agent: when it last ran, its history, and (for admins) Run now and settings.',
  },
  {
    mode: 'help',
    titleKey: 'app.modes.help',
    titleDefault: 'Help',
    descriptionKey: 'help.pages.help',
    descriptionDefault:
      'This page: what each page does, the metrics glossary and how to report a problem.',
  },
];

export interface HelpPageEntry extends HelpCopy {
  path: string;
  /** Set when the registry folds this page into another page's menu item. */
  host?: Mode;
}

const HELP_COPY_BY_MODE = new Map<Mode, HelpCopy>(
  HELP_COPY.map((copy) => [copy.mode, copy])
);

/**
 * The Help list, derived from the route registry so it cannot drift from the
 * nav (#11701): one entry per nav-visible user menu entry, in nav order, with
 * the page copy looked up by mode. Modes folded into another page's menu item
 * (e.g. Screener, Watchlist -> Ideas) carry `host`: they are tabs, not pages, so
 * visibleHelpPages() lists them only when their host page is disabled. A nav
 * page with no copy entry is skipped (the parity test fails on it).
 */
export const HELP_PAGES: HelpPageEntry[] = getMenuEntries('user').flatMap(
  (route) => {
    const copy = HELP_COPY_BY_MODE.get(route.mode);
    return copy
      ? [{ ...copy, path: route.defaultPath({}), host: route.menuMergedInto }]
      : [];
  }
);

/** Help entries whose tab is enabled in this deployment. */
export function visibleHelpPages(
  tabs: TabsConfig,
  disabledTabs?: readonly string[]
): HelpPageEntry[] {
  return HELP_PAGES.filter(
    (entry) =>
      isModeEnabled(entry.mode, tabs, disabledTabs) &&
      // A merged tab is listed only when its host page is disabled and it
      // therefore has its own menu item.
      (!entry.host || !isModeEnabled(entry.host, tabs, disabledTabs))
  );
}

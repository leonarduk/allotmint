import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import i18n from '@/i18n';
import PortfolioPerformance from '@/pages/PortfolioPerformance';
import { configContext, type ConfigContextValue } from '@/ConfigContext';
import type { PerformanceScope } from '@/components/PerformanceScopeSelector';
import type { PerformanceTab } from '@/lib/performanceTabs';

// setupTests stubs useNavigate; these tests follow the URL it produces.
vi.unmock('react-router-dom');

const loaded = vi.hoisted(() => [] as string[]);

vi.mock('@/components/PerformanceDashboard', () => ({
  default: (props: {
    owner: string | null;
    group: string | null;
    days: number;
  }) => {
    loaded.push('overTime');
    return (
      <div data-testid="over-time">{`${props.owner}|${props.group}|${props.days}`}</div>
    );
  },
}));
vi.mock('@/components/ReturnVsCashPanel', () => ({
  default: (props: { owner: string; days: number }) => (
    <div data-testid="return-vs-cash">{`${props.owner}|${props.days}`}</div>
  ),
}));
vi.mock('@/components/PerformanceDiagnosticsPanel', () => ({
  default: (props: { owner: string }) => (
    <div data-testid="diagnostics">{props.owner}</div>
  ),
}));
vi.mock('@/pages/RiskReturn', () => ({
  default: (props: { owner: string | null; group?: string; days: number }) => {
    loaded.push('risk');
    return (
      <div data-testid="risk">{`${props.owner}|${props.group}|${props.days}`}</div>
    );
  },
}));
vi.mock('@/pages/SectorPerformance', () => ({
  default: (props: { owner: string | null; group?: string }) => {
    loaded.push('sectors');
    return <div data-testid="sectors">{`${props.owner}|${props.group}`}</div>;
  },
}));
vi.mock('@/pages/Dividends', () => ({
  default: (props: { owner?: string; group?: string; members?: string[] }) => {
    loaded.push('dividends');
    return (
      <div data-testid="dividends">{`${props.owner}|${props.group}|${props.members}`}</div>
    );
  },
}));
vi.mock('@/pages/TradingCosts', () => ({
  default: (props: {
    owner?: string;
    members?: string[];
    groupName?: string;
  }) => {
    loaded.push('costs');
    return (
      <div data-testid="costs">{`${props.owner}|${props.members}|${props.groupName}`}</div>
    );
  },
}));

const allTabs = {
  performance: true,
  riskreturn: true,
  instrument: true,
  dividends: true,
  tradingcosts: true,
};
const owners = [{ owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] }];
const groups = [
  { slug: 'all', name: 'All', members: ['alex', 'joe'] },
  { slug: 'adults', name: 'Adults', members: ['alex'] },
];
const household: PerformanceScope = { kind: 'group', slug: 'all' };

function LocationProbe() {
  const { pathname, search } = useLocation();
  return <div data-testid="location">{pathname + search}</div>;
}

function renderPage(
  tab: PerformanceTab,
  {
    url = '/',
    scope = household,
    tabs = allTabs,
  }: {
    url?: string;
    scope?: PerformanceScope;
    tabs?: Record<string, boolean>;
  } = {}
) {
  loaded.length = 0;
  const config = { disabledTabs: [], tabs } as unknown as ConfigContextValue;
  return render(
    <configContext.Provider value={config}>
      <MemoryRouter initialEntries={[url]}>
        <PortfolioPerformance
          tab={tab}
          scope={scope}
          owners={owners}
          groups={groups}
        />
        <LocationProbe />
      </MemoryRouter>
    </configContext.Provider>
  );
}

const periodSelect = () =>
  screen.getByLabelText(i18n.t('portfolioPerformance.periodLabel'));
const tabLink = (id: string) =>
  screen.getByRole('link', { name: i18n.t(`portfolioPerformance.tabs.${id}`) });

describe('Portfolio performance page (#12003)', () => {
  it.each([
    ['overTime', 'over-time', 'null|all|365'],
    ['risk', 'risk', 'null|all|365'],
    ['sectors', 'sectors', 'null|all'],
    ['dividends', 'dividends', 'undefined|undefined|undefined'],
    ['costs', 'costs', 'undefined|undefined|undefined'],
  ] as const)('mounts only the %s tab', async (tab, testId, props) => {
    renderPage(tab);

    expect(await screen.findByTestId(testId)).toHaveTextContent(props);
    expect(new Set(loaded)).toEqual(new Set([tab]));
    expect(tabLink(tab)).toHaveAttribute('aria-current', 'page');
  });

  it('shows the return vs cash panel for an owner only (#12205)', async () => {
    const view = renderPage('overTime', {
      url: '/performance/alex?days=30',
      scope: { kind: 'owner', owner: 'alex' },
    });
    expect(await screen.findByTestId('return-vs-cash')).toHaveTextContent('alex|30');
    view.unmount();

    renderPage('overTime');
    await screen.findByTestId('over-time');
    expect(screen.queryByTestId('return-vs-cash')).not.toBeInTheDocument();
  });

  it('offers diagnostics for an owner, opened on demand or by #diagnostics (#12205)', async () => {
    const view = renderPage('overTime', {
      url: '/performance/alex',
      scope: { kind: 'owner', owner: 'alex' },
    });
    await screen.findByTestId('over-time');
    const summary = screen.getByText('Performance Diagnostics – Alex Example');
    expect(screen.queryByTestId('diagnostics')).not.toBeInTheDocument();

    fireEvent.click(summary);
    expect(await screen.findByTestId('diagnostics')).toHaveTextContent('alex');
    view.unmount();

    renderPage('overTime', {
      url: '/performance/alex#diagnostics',
      scope: { kind: 'owner', owner: 'alex' },
    });
    expect(await screen.findByTestId('diagnostics')).toHaveTextContent('alex');
    cleanup();

    renderPage('overTime');
    await screen.findByTestId('over-time');
    expect(screen.queryByText(/Performance Diagnostics/)).not.toBeInTheDocument();
  });

  it('keeps the owner and period on every tab link', async () => {
    renderPage('overTime', {
      url: '/performance/alex?days=30',
      scope: { kind: 'owner', owner: 'alex' },
    });
    await screen.findByTestId('over-time');

    expect(tabLink('risk')).toHaveAttribute(
      'href',
      '/returns-volatility?owner=alex&days=30'
    );
    expect(tabLink('sectors')).toHaveAttribute(
      'href',
      '/instrument?owner=alex&days=30'
    );
    expect(tabLink('dividends')).toHaveAttribute(
      'href',
      '/dividends?owner=alex&days=30'
    );
    expect(tabLink('costs')).toHaveAttribute(
      'href',
      '/trading-costs?owner=alex&days=30'
    );
  });

  it('hides Trading costs when it is switched off', async () => {
    renderPage('overTime', { tabs: { ...allTabs, tradingcosts: false } });
    await screen.findByTestId('over-time');

    expect(
      screen.queryByRole('link', {
        name: i18n.t('portfolioPerformance.tabs.costs'),
      })
    ).toBeNull();
  });

  it('hides the tabs that are switched off', async () => {
    renderPage('overTime', { tabs: { ...allTabs, riskreturn: false } });
    await screen.findByTestId('over-time');

    expect(
      screen.queryByRole('link', {
        name: i18n.t('portfolioPerformance.tabs.risk'),
      })
    ).toBeNull();
  });

  it('puts a chosen period in the URL', async () => {
    renderPage('overTime', { url: '/performance?group=all' });
    await screen.findByTestId('over-time');

    fireEvent.change(periodSelect(), { target: { value: '1095' } });

    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent(
        '/performance?group=all&days=1095'
      )
    );
    expect(screen.getByTestId('over-time')).toHaveTextContent('null|all|1095');
  });

  it('says so when risk vs return cannot show the chosen period', async () => {
    renderPage('risk', { url: '/returns-volatility?group=all&days=7' });

    expect(await screen.findByTestId('risk')).toHaveTextContent('null|all|365');
    expect(periodSelect()).toHaveValue('365');
    expect(screen.getByTestId('period-unavailable')).toHaveTextContent('1W');
    expect(screen.getByRole('option', { name: '1M' })).toBeDisabled();
  });

  it.each(['sectors', 'dividends', 'costs'] as const)(
    'has no shared period on %s',
    (tab) => {
      renderPage(tab);

      expect(
        screen.queryByLabelText(i18n.t('portfolioPerformance.periodLabel'))
      ).toBeNull();
    }
  );

  it("narrows dividends to a group's members", async () => {
    renderPage('dividends', { scope: { kind: 'group', slug: 'adults' } });

    expect(await screen.findByTestId('dividends')).toHaveTextContent(
      'undefined|adults|alex'
    );
  });

  it("narrows trading costs to a group's members", async () => {
    renderPage('costs', { scope: { kind: 'group', slug: 'adults' } });

    expect(await screen.findByTestId('costs')).toHaveTextContent(
      'undefined|alex|Adults'
    );
  });

  it('changes scope without leaving the tab', async () => {
    renderPage('risk', { url: '/returns-volatility?group=all' });
    await screen.findByTestId('risk');

    fireEvent.change(screen.getByLabelText(/^View/), {
      target: { value: 'owner:alex' },
    });

    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent(
        '/returns-volatility?owner=alex'
      )
    );
  });
});

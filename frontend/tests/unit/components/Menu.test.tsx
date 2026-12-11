import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, it, expect, vi } from 'vitest';
import i18n from '@/i18n';
import Menu from '@/components/Menu';
import { configContext, type ConfigContextValue } from '@/ConfigContext';
import { AuthContext } from '@/contexts/auth';
import { MENU_VIEW_STORAGE_KEY, saveMenuView } from '@/lib/menuView';

// The Operations/App cross-links carry a screen-reader-only "(opens in a
// separate tab)" hint, which is part of their accessible names.
const separateTabHint = () =>
  i18n.t('app.opensInSeparateTab', '(opens in a separate tab)');
const operationsGatewayName = () =>
  `${i18n.t('app.operationsLink', 'Operations')} ${separateTabHint()}`;
const backToAppName = () => `${i18n.t('app.userLink')} ${separateTabHint()}`;

const configWithTransactions: ConfigContextValue = {
  relativeViewEnabled: false,
  disabledTabs: [],
  tabs: {
    group: true,
    market: true,
    owner: true,
    instrument: true,
    performance: true,
    transactions: true,
    screener: true,
    trading: true,
    timeseries: true,
    watchlist: true,
    allocation: true,
    rebalance: true,
    movers: true,
    instrumentadmin: true,
    dataadmin: true,
    virtual: true,
    support: true,
    settings: true,
    pension: true,
    reports: true,
    scenario: true,
  },
  theme: 'system',
  reportingCurrency: 'GBP',
  refreshConfig: async () => {},
  setRelativeViewEnabled: () => {},
};

/** Config that enables Family MVP mode — hides non-MVP categories like insights/goals. */
const familyMvpConfig: ConfigContextValue = {
  ...configWithTransactions,
  familyMvpEnabled: true,
};

describe('Menu', () => {
  it('hides links by default and shows them after toggle', async () => {
    render(
      <configContext.Provider value={configWithTransactions}>
        <MemoryRouter>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    const settingsToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.dashboard'),
    });
    expect(settingsToggle).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.queryByRole('menuitem', { name: i18n.t('app.modes.support') })
    ).not.toBeInTheDocument();
    fireEvent.click(settingsToggle);
    expect(settingsToggle).toHaveAttribute('aria-expanded', 'true');
    const assetMixLink = await screen.findByRole('menuitem', {
      name: i18n.t('app.modes.assetMix'),
    });
    expect(assetMixLink).toBeVisible();
    expect(assetMixLink).toHaveAttribute('href', '/allocation');
    fireEvent.click(settingsToggle);
    expect(settingsToggle).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() =>
      expect(
        screen.queryByRole('menuitem', {
          name: i18n.t('app.modes.assetMix'),
        })
      ).not.toBeInTheDocument()
    );
  });

  it('closes an open category when the route changes', async () => {
    render(
      <configContext.Provider value={configWithTransactions}>
        <MemoryRouter initialEntries={['/']}>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    const dashboardToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.dashboard'),
    });
    fireEvent.click(dashboardToggle);
    expect(dashboardToggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(
      await screen.findByRole('menuitem', {
        name: i18n.t('app.modes.assetMix'),
      })
    );
    await waitFor(() =>
      expect(dashboardToggle).toHaveAttribute('aria-expanded', 'false')
    );
  });

  it('updates aria-expanded attribute when toggled', () => {
    render(
      <MemoryRouter>
        <Menu />
      </MemoryRouter>
    );
    const settingsToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.dashboard'),
    });
    expect(settingsToggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(settingsToggle);
    expect(settingsToggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(settingsToggle);
    expect(settingsToggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps only Family MVP tabs on support route', async () => {
    render(
      <MemoryRouter initialEntries={['/support']}>
        <Menu />
      </MemoryRouter>
    );
    expect(
      screen.queryByRole('button', {
        name: i18n.t('app.menuCategories.dashboard'),
      })
    ).toBeNull();
    expect(
      screen.queryByRole('menuitem', { name: i18n.t('app.modes.support') })
    ).not.toBeInTheDocument();
  });

  it('never surfaces the operations console link in the end-user preferences menu (#7226)', () => {
    // The Support/operations-console entry must never appear in the
    // end-user Settings menu, even when its tab is enabled — it now lives
    // in the operations category instead (see the tests below).
    const onLogout = vi.fn();
    render(
      <configContext.Provider value={configWithTransactions}>
        <MemoryRouter>
          <Menu onLogout={onLogout} />
        </MemoryRouter>
      </configContext.Provider>
    );
    const preferencesToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.preferences'),
    });
    fireEvent.click(preferencesToggle);
    expect(
      screen.queryByRole('menuitem', { name: i18n.t('app.modes.support') })
    ).not.toBeInTheDocument();
    // Trading Rules moved to Planning (#11696), so it is not listed here.
    expect(
      screen.queryByRole('menuitem', { name: i18n.t('app.modes.settings') })
    ).not.toBeInTheDocument();
    // Logout remains available in the same category.
    expect(
      screen.getByRole('menuitem', { name: i18n.t('app.logout') })
    ).toBeInTheDocument();
  });

  it('exposes a Glossary link to /metrics-explained from the preferences category (#7230)', async () => {
    render(
      <configContext.Provider value={configWithTransactions}>
        <MemoryRouter>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    const preferencesToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.preferences'),
    });
    fireEvent.click(preferencesToggle);

    const glossaryLink = await screen.findByRole('menuitem', { name: 'Glossary' });
    expect(glossaryLink).toHaveAttribute('href', '/metrics-explained');
  });

  it('shows the operations console alongside Data Admin/Timeseries once already in the operations menu (#7226)', () => {
    // Once the user is already on a support-section page, the operations
    // category lists Support next to the other operations routes — it
    // just never acts as the *entry point* into that area any more.
    render(
      <configContext.Provider value={configWithTransactions}>
        <MemoryRouter initialEntries={['/support']}>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    const operationsToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.operations'),
    });
    fireEvent.click(operationsToggle);
    expect(
      screen.getByRole('menuitem', { name: i18n.t('app.modes.support') })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: i18n.t('app.modes.dataadmin') })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: i18n.t('app.modes.timeseries') })
    ).toBeInTheDocument();
  });

  it('hides the operations console link from the operations menu when its tab is disabled (#7226)', () => {
    // Same config-driven gate the other operations routes already use
    // (tabs[mode] === true && !disabledTabs.includes(mode)) — no bespoke
    // gate reintroduced for Support.
    const config: ConfigContextValue = {
      ...configWithTransactions,
      disabledTabs: ['support'],
      tabs: { ...configWithTransactions.tabs, support: false },
    };
    render(
      <configContext.Provider value={config}>
        <MemoryRouter initialEntries={['/support']}>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    const operationsToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.operations'),
    });
    fireEvent.click(operationsToggle);
    expect(
      screen.queryByRole('menuitem', { name: i18n.t('app.modes.support') })
    ).not.toBeInTheDocument();
    // Peer operations routes stay unaffected.
    expect(
      screen.getByRole('menuitem', { name: i18n.t('app.modes.dataadmin') })
    ).toBeInTheDocument();
  });

  it('offers a reachable gateway into the operations menu from a cold start (#7226)', () => {
    // Regression coverage for the CHANGES REQUESTED finding that deleting
    // the old bespoke "Support" link left the entire operations section
    // (Data Admin/Data Quality/Timeseries/Support/...) unreachable from the
    // menu: this mounts at '/' (a genuine cold start, not already inside
    // support mode) and must find a way in.
    render(
      <configContext.Provider value={configWithTransactions}>
        <MemoryRouter initialEntries={['/']}>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    const preferencesToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.preferences'),
    });
    fireEvent.click(preferencesToggle);
    const gateway = screen.getByRole('menuitem', {
      name: operationsGatewayName(),
    });
    // Targets the first *enabled* operations entry by priority (Timeseries,
    // priority 70) rather than always /support -- see the "renders when
    // Support itself is disabled" test below for why that matters.
    expect(gateway).toHaveAttribute('href', '/timeseries');
    // Opens in (or switches to) the named operations tab alongside the app.
    // No rel="noopener": named-tab lookup needs the opener link.
    expect(gateway).toHaveAttribute('target', 'allotmint-operations');
    expect(gateway).not.toHaveAttribute('rel');
  });

  it('closes the open menus when the operations gateway is clicked (#9575)', () => {
    // The gateway opens a new tab, so the source tab never changes route and
    // the close-on-navigate effect never fires -- the click must close the
    // dropdown and the mobile menu itself.
    render(
      <configContext.Provider value={configWithTransactions}>
        <MemoryRouter initialEntries={['/']}>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    const mobileToggle = screen.getByRole('button', { name: i18n.t('app.menu') });
    fireEvent.click(mobileToggle);
    const preferencesToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.preferences'),
    });
    fireEvent.click(preferencesToggle);
    expect(preferencesToggle).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(
      screen.getByRole('menuitem', { name: operationsGatewayName() })
    );

    expect(preferencesToggle).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.getByRole('button', { name: i18n.t('app.menu') })
    ).toHaveAttribute('aria-expanded', 'false');
  });

  it('targets the first enabled operations entry, not always /support (#7226)', () => {
    // If Support specifically is disabled but a sibling like Data Admin
    // isn't, the gateway must not still point at /support -- that would
    // land on <DisabledFeature /> instead of the operations menu the user
    // was trying to reach.
    const config: ConfigContextValue = {
      ...configWithTransactions,
      disabledTabs: ['support'],
      tabs: {
        ...configWithTransactions.tabs,
        timeseries: false,
        support: false,
      },
    };
    render(
      <configContext.Provider value={config}>
        <MemoryRouter initialEntries={['/']}>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    const preferencesToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.preferences'),
    });
    fireEvent.click(preferencesToggle);
    const gateway = screen.getByRole('menuitem', {
      name: operationsGatewayName(),
    });
    expect(gateway).toHaveAttribute('href', '/instrumentadmin');
  });

  it('hides the operations gateway link in Family MVP mode, matching the old Support link (#7226)', () => {
    // The link this gateway replaces was gated on `!familyMvpEnabled`
    // ("Family MVP keeps that surface out of the simplified experience").
    // The gateway restores that same parity rather than silently loosening
    // it: a Family MVP deployment must not gain a new menu-reachable
    // entry point into the operations console.
    const config: ConfigContextValue = {
      ...configWithTransactions,
      familyMvpEnabled: true,
    };
    render(
      <configContext.Provider value={config}>
        <MemoryRouter initialEntries={['/']}>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    const preferencesToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.preferences'),
    });
    fireEvent.click(preferencesToggle);
    expect(
      screen.queryByRole('menuitem', {
        name: operationsGatewayName(),
      })
    ).not.toBeInTheDocument();
  });

  it('still offers a way back to the main app from an operations page in Family MVP mode (#7226)', () => {
    // The forward gateway is intentionally hidden in Family MVP mode (see
    // above), but the reciprocal "back to the app" link is an unconditional
    // safety net: a maintainer can still reach an operations page by typing
    // its URL directly regardless of Family MVP, and must not be stranded
    // there without navigation once they do.
    const config: ConfigContextValue = {
      ...configWithTransactions,
      familyMvpEnabled: true,
    };
    render(
      <configContext.Provider value={config}>
        <MemoryRouter initialEntries={['/dataadmin']}>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    expect(
      screen.getByRole('link', { name: backToAppName() })
    ).toBeInTheDocument();
  });

  it('hides the operations gateway link when no operations tab is enabled (#7226)', () => {
    const config: ConfigContextValue = {
      ...configWithTransactions,
      tabs: {
        ...configWithTransactions.tabs,
        timeseries: false,
        instrumentadmin: false,
        dataadmin: false,
        support: false,
      },
    };
    render(
      <configContext.Provider value={config}>
        <MemoryRouter initialEntries={['/']}>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    const preferencesToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.preferences'),
    });
    fireEvent.click(preferencesToggle);
    expect(
      screen.queryByRole('menuitem', {
        name: operationsGatewayName(),
      })
    ).not.toBeInTheDocument();
  });

  it('offers a way back to the main app from an operations page (#7226)', () => {
    // The reciprocal half of the same finding: once on a support-section
    // page (not just literally /support -- any of them, here /dataadmin),
    // the dashboard/insights/goals categories are replaced by
    // operations/preferences, so without an explicit link back the user is
    // stranded except for logout/the avatar.
    render(
      <configContext.Provider value={configWithTransactions}>
        <MemoryRouter initialEntries={['/dataadmin']}>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    // A top-level item, not tucked inside a dropdown.
    const backLink = screen.getByRole('link', {
      name: backToAppName(),
    });
    expect(backLink).toHaveAttribute('href', '/?group=all');
    // Switches to the named app tab, opening it only if it isn't open.
    expect(backLink).toHaveAttribute('target', 'allotmint-app');
    // The forward gateway link doesn't also show up while already inside
    // the operations menu -- that would be a redundant self-link.
    expect(
      screen.queryByRole('menuitem', {
        name: operationsGatewayName(),
      })
    ).not.toBeInTheDocument();
  });

  it('closes the open menu when the back-to-app link is clicked (#9575)', () => {
    render(
      <configContext.Provider value={configWithTransactions}>
        <MemoryRouter initialEntries={['/dataadmin']}>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    const adminToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.operations'),
    });
    fireEvent.click(adminToggle);
    expect(adminToggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('link', { name: backToAppName() }));
    expect(adminToggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows only the Admin dropdown plus top-level App and Logout in the admin menu', () => {
    const onLogout = vi.fn();
    render(
      <configContext.Provider value={configWithTransactions}>
        <MemoryRouter initialEntries={['/dataadmin']}>
          <Menu onLogout={onLogout} />
        </MemoryRouter>
      </configContext.Provider>
    );
    expect(screen.getByRole('button', { name: 'Admin' })).toBeInTheDocument();
    // No "Settings" dropdown: nothing in the admin view is a setting.
    expect(
      screen.queryByRole('button', {
        name: i18n.t('app.menuCategories.preferences'),
      })
    ).not.toBeInTheDocument();
    // Top-level items sit outside any role="menu" container, so they are
    // plain links/buttons rather than menuitems.
    expect(
      screen.queryByRole('menuitem', { name: backToAppName() })
    ).not.toBeInTheDocument();
    const logout = screen.getByRole('button', { name: i18n.t('app.logout') });
    fireEvent.click(logout);
    expect(onLogout).toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole('button', {
        name: i18n.t('app.menuCategories.operations'),
      })
    );
    expect(
      screen.getByRole('menuitem', { name: 'Timeseries Editor' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: 'Configuration' })
    ).toBeInTheDocument();
    // The Glossary is an end-user page; it only belongs in the app view.
    expect(
      screen.queryByRole('menuitem', { name: 'Glossary' })
    ).not.toBeInTheDocument();
  });

  it('names the browser tab after the surface it shows (#9575)', () => {
    // The Operations/App links target these names, so each tab must carry
    // the name of the surface it currently shows.
    const { unmount } = render(
      <configContext.Provider value={configWithTransactions}>
        <MemoryRouter initialEntries={['/dataadmin']}>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    expect(window.name).toBe('allotmint-operations');
    unmount();

    render(
      <configContext.Provider value={configWithTransactions}>
        <MemoryRouter initialEntries={['/']}>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    expect(window.name).toBe('allotmint-app');
  });

  it('renders logout button when callback provided', async () => {
    const onLogout = vi.fn();
    i18n.changeLanguage('fr');
    const _config: ConfigContextValue = {
      ...configContext._currentValue,
      familyMvpEnabled: false,
    };
    render(
      <configContext.Provider value={_config}>
        <MemoryRouter>
          <Menu onLogout={onLogout} />
        </MemoryRouter>
      </configContext.Provider>
    );
    const settingsToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.preferences'),
    });
    fireEvent.click(settingsToggle);
    const btn = await screen.findByRole('menuitem', { name: 'Déconnexion' });
    fireEvent.click(btn);
    expect(onLogout).toHaveBeenCalled();
    i18n.changeLanguage('en');
  });

  it('applies 44px touch target sizing to dropdown menu items', async () => {
    const onLogout = vi.fn();
    const _config: ConfigContextValue = {
      ...configContext._currentValue,
      familyMvpEnabled: false,
    };
    render(
      <configContext.Provider value={configWithTransactions}>
        <MemoryRouter>
          <Menu onLogout={onLogout} />
        </MemoryRouter>
      </configContext.Provider>
    );

    const dashboardToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.dashboard'),
    });
    fireEvent.click(dashboardToggle);

    const assetMixLink = await screen.findByRole('menuitem', {
      name: i18n.t('app.modes.assetMix'),
    });
    const preferencesToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.preferences'),
    });
    fireEvent.click(preferencesToggle);
    const logoutButton = await screen.findByRole('menuitem', {
      name: i18n.t('app.logout'),
    });

    expect(assetMixLink).toHaveClass('min-h-11', 'w-full', 'px-3', 'py-2');
    expect(logoutButton).toHaveClass('min-h-11', 'w-full', 'px-3', 'py-2');
  });

  it('uses at least 8px spacing between adjacent dropdown targets', async () => {
    render(
      <MemoryRouter>
        <Menu />
      </MemoryRouter>
    );

    const dashboardToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.dashboard'),
    });
    fireEvent.click(dashboardToggle);

    const firstMenuItem = await screen.findByRole('menuitem', {
      // The owner-scoped portfolio entry was removed from the nav (#6716);
      // the dashboard category now leads with the group (Dashboard) item.
      name: i18n.t('app.modes.group'),
    });
    const list = firstMenuItem.closest('ul');

    expect(list).toHaveClass('gap-2');
  });

  it('renders enabled menu categories in Family MVP mode (#4641)', () => {
    // Family MVP no longer hides categories: insights/goals tabs are enabled in
    // familyMvpConfig, so their category toggles must appear.
    render(
      <configContext.Provider value={familyMvpConfig}>
        <MemoryRouter>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );

    expect(
      screen.getByRole('button', {
        name: i18n.t('app.menuCategories.insights'),
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: i18n.t('app.menuCategories.goals') })
    ).toBeInTheDocument();
  });

  it.each([
    ['Asset Mix enabled', {}, null],
    ['the Current tab disabled', { allocation: false }, '/transactions'],
    ['Transactions disabled', { transactions: false }, null],
  ])(
    'lists Transactions on its own only without Asset Mix: %s (#12032)',
    (_label, overrides, href) => {
      render(
        <configContext.Provider
          value={{
            ...configWithTransactions,
            tabs: { ...configWithTransactions.tabs, ...overrides },
          }}
        >
          <MemoryRouter>
            <Menu />
          </MemoryRouter>
        </configContext.Provider>
      );
      fireEvent.click(
        screen.getByRole('button', {
          name: i18n.t('app.menuCategories.dashboard'),
        })
      );
      const link = screen.queryByRole('menuitem', {
        name: i18n.t('app.modes.transactions'),
      });
      if (href) expect(link).toHaveAttribute('href', href);
      else expect(link).toBeNull();
    }
  );

  it.each([
    ['both Asset Mix tabs enabled', {}, '/allocation', null],
    ['the Current tab disabled', { allocation: false }, null, '/strategy'],
    ['the Target tab disabled', { rebalance: false }, '/allocation', null],
  ])(
    'lists one Asset Mix entry with %s (#12005)',
    (_label, overrides, assetMixHref, strategyHref) => {
      render(
        <configContext.Provider
          value={{
            ...configWithTransactions,
            tabs: { ...configWithTransactions.tabs, ...overrides },
          }}
        >
          <MemoryRouter initialEntries={['/strategy']}>
            <Menu />
          </MemoryRouter>
        </configContext.Provider>
      );
      for (const category of ['dashboard', 'insights']) {
        fireEvent.click(
          screen.getByRole('button', {
            name: i18n.t(`app.menuCategories.${category}`),
          })
        );
        for (const [mode, href] of [
          ['assetMix', category === 'dashboard' ? assetMixHref : null],
          ['rebalance', category === 'insights' ? strategyHref : null],
        ]) {
          const link = screen.queryByRole('menuitem', {
            name: i18n.t(`app.modes.${mode}`),
          });
          if (href) expect(link).toHaveAttribute('href', href);
          else expect(link).toBeNull();
        }
      }
    }
  );

  it.each([
    ['Tax Tools enabled', true, 'taxAndCash', '/tax-tools', 'cashdrag'],
    ['Tax Tools disabled', false, 'cashdrag', '/cash-drag', 'taxAndCash'],
  ])(
    'lists one Planning entry for Cash Drag with %s (#12035)',
    (_label, taxtools, label, href, absent) => {
      render(
        <configContext.Provider
          value={{
            ...configWithTransactions,
            tabs: {
              ...configWithTransactions.tabs,
              taxtools,
              cashdrag: true,
            },
          }}
        >
          <MemoryRouter initialEntries={['/cash-drag']}>
            <Menu />
          </MemoryRouter>
        </configContext.Provider>
      );
      const category = (id: string) =>
        screen.getByRole('button', {
          name: i18n.t(`app.menuCategories.${id}`),
        });
      const item = (mode: string) =>
        screen.queryByRole('menuitem', {
          name: i18n.t(`app.modes.${mode}`),
        });
      expect(category('goals')).toHaveClass('border-blue-600');
      expect(category('insights')).not.toHaveClass('border-blue-600');

      fireEvent.click(category('goals'));
      expect(item(label)).toHaveAttribute('href', href);
      expect(item(label)).toHaveClass('font-semibold');
      expect(item(absent)).toBeNull();

      fireEvent.click(category('insights'));
      expect(item(label)).toBeNull();
    }
  );

  it('hides menu categories whose tabs are all disabled, even in Family MVP mode', () => {
    // Visibility is driven purely by config: disable every insights/goals tab and
    // those categories disappear regardless of Family MVP being enabled.
    const config: ConfigContextValue = {
      ...familyMvpConfig,
      tabs: {
        ...familyMvpConfig.tabs,
        instrument: false,
        screener: false,
        trading: false,
        watchlist: false,
        rebalance: false,
        scenario: false,
        pension: false,
        settings: false,
      },
    };
    render(
      <configContext.Provider value={config}>
        <MemoryRouter>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );

    expect(
      screen.queryByRole('button', {
        name: i18n.t('app.menuCategories.insights'),
      })
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: i18n.t('app.menuCategories.goals') })
    ).toBeNull();
  });

  it('renders logout via AuthContext when no onLogout prop is passed (#4751)', async () => {
    // Standalone routes (e.g. AlertSettings, PerformanceDiagnostics) mount
    // Menu without threading an onLogout prop through. The control must
    // still work by falling back to the app-wide logout registered in
    // AuthContext, so the button isn't silently missing on those pages.
    const contextLogout = vi.fn();
    render(
      <AuthContext.Provider
        value={{
          user: null,
          setUser: () => {},
          logout: contextLogout,
          setLogout: () => {},
        }}
      >
        <MemoryRouter>
          <Menu />
        </MemoryRouter>
      </AuthContext.Provider>
    );
    const preferencesToggle = screen.getByRole('button', {
      name: i18n.t('app.menuCategories.preferences'),
    });
    fireEvent.click(preferencesToggle);
    const btn = await screen.findByRole('menuitem', {
      name: i18n.t('app.logout'),
    });
    fireEvent.click(btn);
    expect(contextLogout).toHaveBeenCalled();
  });

  it('hides logout when neither onLogout prop nor AuthContext logout is available', () => {
    render(
      <MemoryRouter>
        <Menu />
      </MemoryRouter>
    );
    expect(
      screen.queryByRole('menuitem', { name: i18n.t('app.logout') })
    ).not.toBeInTheDocument();
  });

  it('toggles the mobile menu list via the hamburger button (#5382)', () => {
    // The hamburger is the mobile-collapse control (hidden at sm: and above via
    // Tailwind); jsdom can't evaluate the sm: media query, but it can verify the
    // mobileMenuOpen state drives both the aria-expanded flag and the "hidden"/
    // "flex" class swap on the menu list, which is what actually collapses it.
    render(
      <MemoryRouter>
        <Menu />
      </MemoryRouter>
    );
    const hamburger = screen.getByRole('button', { name: i18n.t('app.menu') });
    const menuList = document.getElementById('app-main-menu');
    expect(hamburger).toHaveAttribute('aria-expanded', 'false');
    expect(hamburger).toHaveAttribute('aria-controls', 'app-main-menu');
    expect(menuList).toHaveClass('hidden');
    expect(menuList).not.toHaveClass('flex');

    fireEvent.click(hamburger);
    expect(hamburger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: i18n.t('app.close') })).toBe(hamburger);
    expect(menuList).toHaveClass('flex');
    expect(menuList).not.toHaveClass('hidden');

    fireEvent.click(hamburger);
    expect(hamburger).toHaveAttribute('aria-expanded', 'false');
    expect(menuList).toHaveClass('hidden');
  });

  it('closes the mobile menu when Escape is pressed (#5382)', () => {
    render(
      <MemoryRouter>
        <Menu />
      </MemoryRouter>
    );
    const hamburger = screen.getByRole('button', { name: i18n.t('app.menu') });
    fireEvent.click(hamburger);
    expect(hamburger).toHaveAttribute('aria-expanded', 'true');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(hamburger).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes the mobile menu when clicking outside the nav (#5382)', () => {
    // Menu's click-outside handler checks mobileMenuRef.current.contains(event.target)
    // via a plain document-level mousedown listener (no composedPath()). Firing the
    // event on a real sibling element outside the <nav ref={mobileMenuRef}> exercises
    // that exact containment check rather than assuming it (#5440).
    render(
      <div>
        <MemoryRouter>
          <Menu />
        </MemoryRouter>
        <div data-testid="outside">outside content</div>
      </div>
    );
    const hamburger = screen.getByRole('button', { name: i18n.t('app.menu') });
    fireEvent.click(hamburger);
    expect(hamburger).toHaveAttribute('aria-expanded', 'true');

    fireEvent.mouseDown(screen.getByTestId('outside'));
    expect(hamburger).toHaveAttribute('aria-expanded', 'false');
  });

  it('does not close the mobile menu when clicking inside the nav (#5440)', () => {
    // Negative case for the click-outside handler: mobileMenuRef wraps both the
    // hamburger button and the <ul id="app-main-menu"> menu list, so a mousedown
    // anywhere inside either must NOT collapse the menu.
    render(
      <MemoryRouter>
        <Menu />
      </MemoryRouter>
    );
    const hamburger = screen.getByRole('button', { name: i18n.t('app.menu') });
    fireEvent.click(hamburger);
    expect(hamburger).toHaveAttribute('aria-expanded', 'true');

    const menuList = document.getElementById('app-main-menu');
    fireEvent.mouseDown(menuList as HTMLElement);
    expect(hamburger).toHaveAttribute('aria-expanded', 'true');

    fireEvent.mouseDown(hamburger);
    expect(hamburger).toHaveAttribute('aria-expanded', 'true');

    // Clicking the <nav> wrapper itself -- the element mobileMenuRef directly
    // references -- is the most direct test of the containment boundary (#5490).
    const nav = document.querySelector('nav');
    fireEvent.mouseDown(nav as HTMLElement);
    expect(hamburger).toHaveAttribute('aria-expanded', 'true');
  });

  it.each([
    ['MVP', true],
    ['non-MVP', false],
  ])(
    'shows the logout button in %s mode (#4490)',
    async (_label, familyMvpEnabled) => {
      // The !familyMvpEnabled guard around the logout button was removed in
      // PR #4482; assert visibility explicitly in both modes so a regression
      // reintroducing that guard is caught directly.
      const onLogout = vi.fn();
      const config: ConfigContextValue = {
        ...configWithTransactions,
        familyMvpEnabled,
      };
      render(
        <configContext.Provider value={config}>
          <MemoryRouter>
            <Menu onLogout={onLogout} />
          </MemoryRouter>
        </configContext.Provider>
      );
      const preferencesToggle = screen.getByRole('button', {
        name: i18n.t('app.menuCategories.preferences'),
      });
      fireEvent.click(preferencesToggle);

      expect(
        await screen.findByRole('menuitem', { name: i18n.t('app.logout') })
      ).toBeInTheDocument();
    }
  );
});

describe('Menu: Ideas page (#9852)', () => {
  const openInsights = () =>
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('app.menuCategories.insights') })
    );

  it('shows one Ideas item instead of separate Trading, Screener and Watchlist items', () => {
    render(
      <configContext.Provider value={configWithTransactions}>
        <MemoryRouter>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    openInsights();
    expect(
      screen.getByRole('menuitem', { name: i18n.t('app.modes.ideas') })
    ).toHaveAttribute('href', '/trading');
    expect(
      screen.queryByRole('menuitem', { name: i18n.t('app.modes.screener') })
    ).toBeNull();
    expect(
      screen.queryByRole('menuitem', { name: i18n.t('app.modes.watchlist') })
    ).toBeNull();
  });

  it('highlights Ideas while on the Screen tab', () => {
    render(
      <configContext.Provider value={configWithTransactions}>
        <MemoryRouter initialEntries={['/screener']}>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    openInsights();
    expect(
      screen.getByRole('menuitem', { name: i18n.t('app.modes.ideas') })
    ).toHaveClass('font-semibold');
  });

  it('keeps Screener and Watchlist items when trading signals are disabled', () => {
    render(
      <configContext.Provider
        value={{
          ...configWithTransactions,
          tabs: { ...configWithTransactions.tabs, trading: false },
        }}
      >
        <MemoryRouter>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    openInsights();
    expect(
      screen.getByRole('menuitem', { name: i18n.t('app.modes.screener') })
    ).toHaveAttribute('href', '/screener');
    expect(
      screen.getByRole('menuitem', { name: i18n.t('app.modes.watchlist') })
    ).toHaveAttribute('href', '/watchlist');
    expect(
      screen.queryByRole('menuitem', { name: i18n.t('app.modes.ideas') })
    ).toBeNull();
  });
});

describe('Menu: Markets page', () => {
  const renderOpenMenu = (path = '/', tabs = {}) => {
    render(
      <configContext.Provider
        value={{
          ...configWithTransactions,
          tabs: { ...configWithTransactions.tabs, ...tabs },
        }}
      >
        <MemoryRouter initialEntries={[path]}>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('app.menuCategories.dashboard') })
    );
  };
  const item = (key: string) =>
    screen.queryByRole('menuitem', { name: i18n.t(`app.modes.${key}`) });

  it('shows one Markets item instead of Market Overview and Movers', () => {
    renderOpenMenu();
    expect(item('markets')).toHaveAttribute('href', '/market');
    expect(item('market')).toBeNull();
    expect(item('movers')).toBeNull();
  });

  it('highlights Markets while on the Your movers tab', () => {
    renderOpenMenu('/movers');
    expect(item('markets')).toHaveClass('font-semibold');
  });

  it('keeps a Movers item when the market tab is disabled', () => {
    renderOpenMenu('/', { market: false });
    expect(item('movers')).toHaveAttribute('href', '/movers');
    expect(item('markets')).toBeNull();
  });
});

describe('Menu: simple and advanced (#12077)', () => {
  afterEach(() => localStorage.clear());

  const allPagesTabs = {
    ...configWithTransactions.tabs,
    taxtools: true,
    'trade-compliance': true,
    alertsettings: true,
    accounts: true,
    help: true,
  };
  const renderMenu = (path = '/', config: Partial<ConfigContextValue> = {}) =>
    render(
      <configContext.Provider
        value={{ ...configWithTransactions, tabs: allPagesTabs, ...config }}
      >
        <MemoryRouter initialEntries={[path]}>
          <Menu />
        </MemoryRouter>
      </configContext.Provider>
    );
  const category = (key: string) =>
    screen.queryByRole('button', {
      name: i18n.t(`app.menuCategories.${key}`),
    });
  const open = (key: string) => fireEvent.click(category(key)!);
  const item = (key: string) =>
    screen.queryByRole('menuitem', { name: i18n.t(`app.modes.${key}`) });
  const advancedSwitch = () =>
    screen.queryByRole('switch', { name: i18n.t('app.advancedMenu') });
  const gateway = () =>
    screen.queryByRole('menuitem', { name: operationsGatewayName() });

  it('lists only the planner pages, with the switch off', () => {
    saveMenuView('simple');
    renderMenu();

    expect(advancedSwitch()).toHaveAttribute('aria-checked', 'false');
    // Every Research page is advanced, so the whole category goes.
    expect(category('insights')).toBeNull();

    open('dashboard');
    expect(item('group')).not.toBeNull();
    expect(item('portfolioperformance')).toHaveAttribute('href', '/performance');
    expect(item('assetMix')).toHaveAttribute('href', '/allocation');
    expect(item('markets')).toHaveAttribute('href', '/market');
    expect(item('reports')).toBeNull();

    open('goals');
    expect(item('pension')).not.toBeNull();
    expect(item('trade-compliance')).toBeNull();

    open('preferences');
    expect(item('accounts')).not.toBeNull();
    expect(item('help')).not.toBeNull();
    expect(item('alertsettings')).toBeNull();
    expect(gateway()).toBeNull();
  });

  it('restores the full menu when switched on, and remembers it', () => {
    saveMenuView('simple');
    const { unmount } = renderMenu();

    fireEvent.click(advancedSwitch()!);

    expect(advancedSwitch()).toHaveAttribute('aria-checked', 'true');
    expect(localStorage.getItem(MENU_VIEW_STORAGE_KEY)).toBe('advanced');
    open('insights');
    expect(item('ideas')).toHaveAttribute('href', '/trading');
    open('preferences');
    expect(gateway()).not.toBeNull();

    unmount();
    renderMenu();
    expect(advancedSwitch()).toHaveAttribute('aria-checked', 'true');
    expect(category('insights')).not.toBeNull();
  });

  it('returns to the short menu when switched off', () => {
    saveMenuView('advanced');
    renderMenu();

    fireEvent.click(advancedSwitch()!);

    expect(localStorage.getItem(MENU_VIEW_STORAGE_KEY)).toBe('simple');
    expect(category('insights')).toBeNull();
  });

  it.each(['simple', 'advanced'] as const)(
    'never lists a page the deployment has disabled (%s)',
    (view) => {
      saveMenuView(view);
      renderMenu('/', {
        tabs: { ...allPagesTabs, pension: false },
        disabledTabs: ['allocation'],
      });

      open('goals');
      expect(item('pension')).toBeNull();
      open('dashboard');
      expect(item('assetMix')).toBeNull();
      // The Target tab of a disabled Asset Mix keeps its place in both views.
      open('insights');
      expect(item('rebalance')).not.toBeNull();
    }
  );

  it('opens an advanced page without switching or listing it', () => {
    saveMenuView('simple');
    renderMenu('/reports');

    expect(advancedSwitch()).toHaveAttribute('aria-checked', 'false');
    open('dashboard');
    expect(item('reports')).toBeNull();
    expect(item('group')).not.toBeNull();
  });

  it('leaves the admin menu whole and without the switch', () => {
    saveMenuView('simple');
    renderMenu('/dataadmin');

    expect(advancedSwitch()).toBeNull();
    open('operations');
    expect(item('timeseries')).not.toBeNull();
  });
});

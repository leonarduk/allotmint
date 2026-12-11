import { render, screen, waitFor } from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
// Load App's module graph once while the file is collected. Each test below
// re-imports App after vi.resetModules(), which is cheap once Vite has
// transformed the graph — but the first cold transform of App's eager imports
// can exceed the per-test timeout on a loaded machine, failing whichever test
// happens to run first. Paying it here keeps it out of every test body.
import "@/App";

const baseConfig = {
  relativeViewEnabled: false,
  disabledTabs: ["owner", "performance", "transactions"],
  tabs: {
    group: true,
    market: true,
    owner: false,
    instrument: true,
    performance: false,
    transactions: false,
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
    research: true,
    support: true,
    settings: true,
    profile: false,
    alerts: true,
    pension: true,
    trail: false,
    alertsettings: true,
    taxtools: false,
    "trade-compliance": false,
    reports: false,
    scenario: true,
  },
  theme: "system",
  reportingCurrency: "GBP",
  enableAdvancedAnalytics: true,
  refreshConfig: vi.fn(),
  setRelativeViewEnabled: vi.fn(),
};

async function mockCommonAppDependencies() {
  vi.doMock("@/api", async () => {
    const actual = await vi.importActual<typeof import("@/api")>("@/api");
    return {
      ...actual,
      getOwners: vi.fn().mockResolvedValue([]),
      getGroups: vi
        .fn()
        .mockResolvedValue([{ slug: "kids", name: "Kids", members: [] }]),
      getGroupInstruments: vi.fn().mockResolvedValue([]),
      getPortfolio: vi.fn(),
      refreshPrices: vi.fn(),
      getAlerts: vi.fn().mockResolvedValue([]),
      getNudges: vi.fn().mockResolvedValue([]),
      getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
      getCompliance: vi
        .fn()
        .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
      getTimeseries: vi.fn().mockResolvedValue([]),
      saveTimeseries: vi.fn(),
      refetchTimeseries: vi.fn(),
      rebuildTimeseriesCache: vi.fn(),
      getTradingSignals: vi.fn().mockResolvedValue([]),
      getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
    };
  });
}

function mockConfig(overrides: Record<string, unknown>) {
  vi.doMock("@/ConfigContext", async () => {
    const actual = await vi.importActual<typeof import("@/ConfigContext")>("@/ConfigContext");
    return {
      ...actual,
      useConfig: () => ({
        ...baseConfig,
        ...overrides,
      }),
    };
  });
}

async function renderAppAt(path: string) {
  const App = (await import("@/App")).default;
  const router = createMemoryRouter(
    [{ path: "*", element: <App /> }],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe("App family MVP redirects", () => {
  beforeEach(() => {
    vi.resetModules();
    // App fires requests these tests don't mock (watchlists, the group page's
    // portfolio and metrics, opportunities). Against no backend they reject a
    // moment later and log a warning; when that lands after the file's last
    // test, Vitest's worker is already closing and the run fails with
    // "Closing rpc while onUserConsoleLog was pending" (#10896). These tests
    // only check routing, so a request that never settles is enough and
    // leaves nothing to log once a test ends.
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));
  });

  it("does not redirect root routes before config finishes loading", async () => {
    window.history.pushState({}, "", "/");

    mockConfig({ configLoaded: false });

    await mockCommonAppDependencies();

    const router = await renderAppAt("/");

    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  });

  it("renders movers page content when family MVP is enabled and the movers tab is enabled", async () => {
    // #4641: Family MVP no longer hides enabled tabs. With movers enabled the
    // page must render instead of being bounced back to the entry path.
    mockConfig({
      configLoaded: true,
      familyMvpEnabled: true,
      disabledTabs: [],
      tabs: {
        ...baseConfig.tabs,
        owner: true,
        movers: true,
      },
    });

    vi.doMock("@/pages/TopMovers", () => ({
      default: () => <h1>Movers</h1>,
    }));

    await mockCommonAppDependencies();

    const router = await renderAppAt("/movers");

    expect(await screen.findByRole("heading", { name: /movers/i })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/movers");
  });

  it("renders movers page content when family MVP is disabled", async () => {
    mockConfig({
      configLoaded: true,
      familyMvpEnabled: false,
      disabledTabs: [],
      tabs: {
        ...baseConfig.tabs,
        owner: true,
      },
    });

    vi.doMock("@/pages/TopMovers", () => ({
      default: () => <h1>Movers</h1>,
    }));

    await mockCommonAppDependencies();

    await renderAppAt("/movers");

    expect(await screen.findByRole("heading", { name: /movers/i })).toBeInTheDocument();
  });

  it("preserves movers fallback when family MVP has no available entry path", async () => {
    mockConfig({
      configLoaded: true,
      familyMvpEnabled: true,
      disabledTabs: ["owner", "performance", "transactions"],
      tabs: {
        ...baseConfig.tabs,
        owner: false,
        performance: false,
        transactions: false,
      },
    });

    vi.doMock("@/pages/TopMovers", () => ({
      default: () => <h1>Movers</h1>,
    }));

    await mockCommonAppDependencies();

    await renderAppAt("/movers");

    expect(await screen.findByRole("heading", { name: /movers/i })).toBeInTheDocument();
  });

  it("renders group view content when family MVP is enabled and the group tab is enabled", async () => {
    // #4641: an enabled group tab is reachable in Family MVP mode. The bare-root
    // redirect only fires for '/' with no query, so '/?group=kids' stays put.
    mockConfig({
      configLoaded: true,
      familyMvpEnabled: true,
      disabledTabs: [],
      tabs: {
        ...baseConfig.tabs,
        owner: true,
        group: true,
      },
    });

    vi.doMock("@/components/GroupPortfolioView", () => ({
      GroupPortfolioView: () => <section>Group Portfolio View</section>,
    }));

    await mockCommonAppDependencies();

    const router = await renderAppAt("/?group=kids");

    expect(await screen.findByText("Group Portfolio View")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
    expect(router.state.location.search).toBe("?group=kids");
  });

  it("does not bounce the default group view to the entry path in Family MVP mode (#5075)", async () => {
    // Reported bug: clicking the "Overview" menu link (which resolves to the
    // default "all" group) landed on the transactions/input page instead of
    // the group view. `/?group=all` used to get normalised straight back to a
    // bare '/', which the entry-path redirect above then intercepted.
    mockConfig({
      configLoaded: true,
      familyMvpEnabled: true,
      disabledTabs: [],
      tabs: {
        ...baseConfig.tabs,
        owner: true,
        group: true,
        transactions: true,
      },
    });

    vi.doMock("@/components/GroupPortfolioView", () => ({
      GroupPortfolioView: () => <section>Group Portfolio View</section>,
    }));

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([]),
        getGroups: vi
          .fn()
          .mockResolvedValue([{ slug: "all", name: "At a glance", members: [] }]),
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getPortfolio: vi.fn(),
        refreshPrices: vi.fn(),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTimeseries: vi.fn().mockResolvedValue([]),
        saveTimeseries: vi.fn(),
        refetchTimeseries: vi.fn(),
        rebuildTimeseriesCache: vi.fn(),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
      };
    });

    const router = await renderAppAt("/?group=all");

    expect(await screen.findByText("Group Portfolio View")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
    expect(router.state.location.search).toBe("?group=all");
  });

  it("does not bounce /research/:ticker back to the entry path in Family MVP mode", async () => {
    // The reported bug (#4641): the header search bar navigates to /research/:t,
    // which Family MVP previously reverted to /input. With research enabled it
    // must now stay on the research route.
    mockConfig({
      configLoaded: true,
      familyMvpEnabled: true,
      disabledTabs: [],
      tabs: {
        ...baseConfig.tabs,
        owner: true,
        research: true,
      },
    });

    // The real page is lazy behind a 300ms delay and slow to import, so it
    // used to finish loading after the test (often after the whole file) and
    // log a "suspended resource" warning into Vitest's teardown (#10896). A
    // stub that the test waits for keeps the load inside the test.
    vi.doMock("@/pages/InstrumentResearch", () => ({
      default: ({ ticker }: { ticker: string }) => <h1>Research {ticker}</h1>,
    }));

    await mockCommonAppDependencies();

    const router = await renderAppAt("/research/MSFT");

    await waitFor(() => {
      const marker = screen.getByTestId("active-route-marker");
      expect(marker).toHaveAttribute("data-mode", "research");
    });
    expect(await screen.findByRole("heading", { name: "Research MSFT" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/research/MSFT");
  });

  it("does not bounce /settings back to the entry path in Family MVP mode", async () => {
    // The avatar/user-settings link targets /settings, also previously reverted.
    mockConfig({
      configLoaded: true,
      familyMvpEnabled: true,
      disabledTabs: [],
      tabs: {
        ...baseConfig.tabs,
        owner: true,
        settings: true,
      },
    });

    await mockCommonAppDependencies();

    const router = await renderAppAt("/trading-rules");

    await waitFor(() => {
      const marker = screen.getByTestId("active-route-marker");
      expect(marker).toHaveAttribute("data-mode", "settings");
    });
    expect(router.state.location.pathname).toBe("/trading-rules");
  });

  it("explains a disabled tab in Family MVP mode", async () => {
    mockConfig({
      configLoaded: true,
      familyMvpEnabled: true,
      disabledTabs: ["movers"],
      tabs: {
        ...baseConfig.tabs,
        owner: true,
        movers: false,
      },
    });

    vi.doMock("@/pages/TopMovers", () => ({
      default: () => <h1>Movers</h1>,
    }));

    await mockCommonAppDependencies();

    const router = await renderAppAt("/movers");

    expect(
      await screen.findByText("This feature isn't enabled for this application."),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/movers");
    expect(screen.queryByRole("heading", { name: /movers/i })).not.toBeInTheDocument();
  });
});

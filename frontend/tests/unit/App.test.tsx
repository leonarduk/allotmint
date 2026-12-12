import type { ReactNode } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import {
  MemoryRouter,
  Link,
  RouterProvider,
  createMemoryRouter,
  useLocation,
} from "react-router-dom";
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { InstrumentSummary, Portfolio } from "@/types";
// Load App's module graph once while the file is collected, so the cold
// transform of App's eager imports isn't charged to whichever test first
// re-imports App after vi.resetModules() (see App.familyMvpRedirect.test.tsx).
import "@/App";

function LocationDisplay() {
  const { pathname } = useLocation();
  return <div data-testid="location-display">{pathname}</div>;
}

const mockTradingSignals = vi.fn();
const mockComplianceWarnings = vi.fn();

vi.mock("@/components/TopMoversSummary", () => ({
  TopMoversSummary: () => <div data-testid="top-movers-summary" />,
}));

vi.mock("@/components/ComplianceWarnings", () => ({
  ComplianceWarnings: ({ owners }: { owners: string[] }) => {
    mockComplianceWarnings(owners);
    return null;
  },
}));

// Dynamic import after setting location and mocking APIs

/** Default configContext value with configLoaded:true and familyMvpEnabled:false.
 *  Used in tests that rely on the route-sync useEffect, which is gated by configLoaded. */
const makeConfigValue = (overrides: Record<string, unknown> = {}) => ({
  theme: "system" as const,
  relativeViewEnabled: false,
  configLoaded: true,
  familyMvpEnabled: false,
  disabledTabs: [] as string[],
  tabs: {
    group: true, market: true, owner: true, instrument: true,
    performance: true, transactions: true, trading: true, screener: true,
    timeseries: true, watchlist: true, allocation: true, rebalance: true,
    movers: true, instrumentadmin: true, dataadmin: true, virtual: true,
    support: true, settings: true, pension: true, reports: true,
    scenario: true, research: true, alerts: true, alertsettings: true,
    profile: false, taxtools: false, "trade-compliance": false,
  },
  reportingCurrency: "GBP",
  refreshConfig: vi.fn(),
  setRelativeViewEnabled: () => {},
  ...overrides,
});

describe("App", () => {
  beforeEach(() => {
    vi.resetModules();
    mockTradingSignals.mockReset();
    mockComplianceWarnings.mockReset();
    (globalThis as any).lastRefresh = null;
  });

  it.each([
    ["/", "all", ["alice", "bob"], "/", 0],
    ["/?owner=alice", "all", ["alice"], "/?owner=alice", 0],
    ["/?owner=alice&account=isa", "all", ["alice"], "/?owner=alice&account=isa", 0],
    ["/?account=isa", "all", ["alice", "bob"], "/", 1],
    ["/?owner=family", "family", ["alice", "bob"], "/?owner=family", 0],
    ["/portfolio/alice", "all", ["alice"], "/?owner=alice", 1],
    [
      "/portfolio/alice/?group=kids&owner=bob&account=isa",
      "all",
      ["alice"],
      "/?owner=alice&account=isa",
      1,
    ],
    [
      "/portfolio/family?period=1y",
      "family",
      ["alice", "bob"],
      "/?period=1y&owner=family",
      1,
    ],
  ])(
    "renders %s through the merged portfolio with the canonical URL",
    async (entry, expectedSlug, expectedComplianceOwners, expectedUrl, expectedNavigationCount) => {
      const mockGetPortfolio = vi.fn();
      vi.doMock("@/components/GroupPortfolioView", () => ({
        GroupPortfolioView: ({ slug, notices }: { slug: string; notices?: ReactNode }) => {
          const location = useLocation();
          return (
            <>
              {notices}
              <div data-testid="group-portfolio-view">
                {slug}|{location.pathname}{location.search}
              </div>
            </>
          );
        },
      }));
      vi.doMock("@/api", async () => {
        const actual = await vi.importActual<typeof import("@/api")>("@/api");
        return {
          ...actual,
          getOwners: vi.fn().mockResolvedValue([
            { owner: "alice", accounts: [] },
            { owner: "bob", accounts: [] },
          ]),
          getGroups: vi.fn().mockResolvedValue([
            { slug: "all", name: "All", members: ["alice", "bob"] },
            { slug: "family", name: "Family", members: ["alice", "bob"] },
          ]),
          getPortfolio: mockGetPortfolio,
          getGroupInstruments: vi.fn().mockResolvedValue([]),
        };
      });

      const { default: App } = await import("@/App");
      const { configContext } = await import("@/ConfigContext");
      const router = createMemoryRouter(
        [
          {
            path: "*",
            element: (
              <configContext.Provider value={makeConfigValue()}>
                <App />
              </configContext.Provider>
            ),
          },
        ],
        { initialEntries: [entry] },
      );
      let navigationCount = 0;
      const unsubscribe = router.subscribe(() => {
        navigationCount += 1;
      });

      const { unmount } = render(<RouterProvider router={router} />);

      expect(await screen.findByTestId("group-portfolio-view")).toHaveTextContent(
        `${expectedSlug}|${expectedUrl}`,
      );
      await waitFor(() =>
        expect(mockComplianceWarnings.mock.calls).toContainEqual([
          expectedComplianceOwners,
        ]),
      );
      expect(navigationCount).toBe(expectedNavigationCount);
      expect(mockGetPortfolio).not.toHaveBeenCalled();
      unsubscribe();
      unmount();
      vi.doUnmock("@/components/GroupPortfolioView");
    },
    15_000,
  );

  it("fetches compliance once per owner despite multiple App re-renders during hydration (#6573)", async () => {
    // Regression test for #6573: App.tsx used to rebuild
    // `portfolioComplianceOwners` as a fresh array literal on every render.
    // ComplianceWarnings keys its fetch effect on that array (via useFetch),
    // so every App re-render during hydration (ownersReq/groupsReq
    // resolving, route-sync effects) refired GET /compliance/{owner}. This
    // uses the real ComplianceWarnings component (unmocked for this test
    // only) so the fetch call count reflects the actual fetch-effect
    // dependency behaviour, not just the mocked owners prop.
    window.history.pushState({}, "", "/?owner=alice");
    vi.doUnmock("@/components/ComplianceWarnings");

    const mockGetCompliance = vi.fn().mockResolvedValue({
      owner: "alice",
      warnings: [],
      trade_counts: {},
    });

    vi.doMock("@/components/GroupPortfolioView", () => ({
      GroupPortfolioView: ({ notices }: { notices?: ReactNode }) => (
        <div data-testid="group-portfolio-view">{notices}</div>
      ),
    }));

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([
          { owner: "alice", accounts: [] },
          { owner: "bob", accounts: [] },
        ]),
        getGroups: vi.fn().mockResolvedValue([
          { slug: "all", name: "All", members: ["alice", "bob"] },
          { slug: "family", name: "Family", members: ["alice", "bob"] },
        ]),
        getPortfolio: vi.fn(),
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getCompliance: mockGetCompliance,
        complianceForOwner: mockGetCompliance,
      };
    });

    try {
      const { default: App } = await import("@/App");
      const { configContext } = await import("@/ConfigContext");

      render(
        <configContext.Provider
          value={makeConfigValue({
            tabs: { ...makeConfigValue().tabs, "trade-compliance": true },
          })}
        >
          <MemoryRouter initialEntries={["/?owner=alice"]}>
            <App />
          </MemoryRouter>
        </configContext.Provider>,
      );

      await screen.findByTestId("group-portfolio-view");
      await waitFor(() => expect(mockGetCompliance).toHaveBeenCalled());

      // Flush the remaining hydration cascade (further ownersReq/groupsReq
      // state settling, route-sync effects) so any extra re-renders the old
      // unmemoized code would have produced extra fetches for have a chance
      // to fire before asserting the final call count.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(mockGetCompliance).toHaveBeenCalledTimes(1);
      expect(mockGetCompliance).toHaveBeenCalledWith("alice");
    } finally {
      // Restore the module-level mocks for subsequent tests, even if an
      // assertion above threw.
      vi.doMock("@/components/ComplianceWarnings", () => ({
        ComplianceWarnings: ({ owners }: { owners: string[] }) => {
          mockComplianceWarnings(owners);
          return null;
        },
      }));
      vi.doUnmock("@/components/GroupPortfolioView");
    }
  });

  it("loads the group slug from the URL", async () => {
    window.history.pushState({}, "", "/?group=kids");

    const mockGetGroupPortfolio = vi.fn().mockResolvedValue({
      name: "Kids",
      slug: "kids",
      accounts: [],
      trades_this_month: 0,
      trades_remaining: 0,
    });
    const mockGetGroupAlpha = vi
      .fn()
      .mockResolvedValue({ alpha_vs_benchmark: 0 });
    const mockGetGroupTracking = vi.fn().mockResolvedValue({ tracking_error: 0 });
    const mockGetGroupMaxDrawdown = vi
      .fn()
      .mockResolvedValue({ max_drawdown: 0 });
    const mockGetGroupSector = vi.fn().mockResolvedValue([]);
    const mockGetGroupRegion = vi.fn().mockResolvedValue([]);
    const mockGetGroupMovers = vi
      .fn()
      .mockResolvedValue({ gainers: [], losers: [] });
    const mockGetGroupInstruments = vi.fn().mockResolvedValue([]);
    const mockGetGroups = vi.fn().mockResolvedValue([
      { slug: "family", name: "Family", members: [] },
      { slug: "kids", name: "Kids", members: [] },
    ]);
    mockGetGroupPortfolio.mockName("getGroupPortfolio");
    mockGetGroups.mockName("getGroups");

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([]),
        getGroups: mockGetGroups,
        getGroupPortfolio: mockGetGroupPortfolio,
        getGroupAlphaVsBenchmark: mockGetGroupAlpha,
        getGroupTrackingError: mockGetGroupTracking,
        getGroupMaxDrawdown: mockGetGroupMaxDrawdown,
        getGroupSectorContributions: mockGetGroupSector,
        getGroupRegionContributions: mockGetGroupRegion,
        getGroupMovers: mockGetGroupMovers,
        getGroupInstruments: mockGetGroupInstruments,
        getCachedGroupInstruments: undefined,
        listInstrumentGroups: vi.fn().mockResolvedValue([]),
        listInstrumentGroupingDefinitions: vi.fn().mockResolvedValue([]),
        getPortfolio: vi.fn(),
        refreshPrices: vi.fn(),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTimeseries: vi.fn(),
        saveTimeseries: vi.fn(),
        refetchTimeseries: vi.fn(),
        rebuildTimeseriesCache: vi.fn(),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
      };
    });

    const { default: App } = await import("@/App");

    render(
      <MemoryRouter initialEntries={["/?group=kids"]}>
        <App />
      </MemoryRouter>,
    );

    await waitFor(() => expect(mockGetGroupPortfolio).toHaveBeenCalled());
    expect(mockGetGroupPortfolio).toHaveBeenCalledWith("kids", {
      asOf: undefined,
    });
    // Holdings default to the aggregated rollup view, so instruments are
    // fetched with the group slug and no scope filters.
    await waitFor(() =>
      expect(mockGetGroupInstruments).toHaveBeenCalledWith(
        "kids",
        { owner: undefined, account_type: undefined },
        { asOf: undefined },
      ),
    );
  }, 10_000);

  it("loads /instrument/all rows from group holdings API", async () => {
    window.history.pushState({}, "", "/instrument/all");

    let resolveInstruments: (rows: InstrumentSummary[]) => void;
    const mockGetGroupInstruments = vi.fn().mockReturnValue(
      new Promise<InstrumentSummary[]>((resolve) => {
        resolveInstruments = resolve;
      }),
    );

    let capturedRows: InstrumentSummary[] = [];

    vi.doMock("@/components/InstrumentTable", () => ({
      InstrumentTable: ({ rows }: { rows: InstrumentSummary[] }) => {
        capturedRows = rows;
        return (
          <div data-testid="instrument-table">
            {rows.map((row) => (
              <span key={row.ticker}>{row.ticker}</span>
            ))}
          </div>
        );
      },
    }));

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([]),
        getGroups: vi
          .fn()
          .mockResolvedValue([{ slug: "all", name: "All Instruments", members: [] }]),
        getPortfolio: vi.fn(),
        getGroupInstruments: mockGetGroupInstruments,
        listInstrumentGroups: vi.fn().mockResolvedValue([]),
        listInstrumentGroupingDefinitions: vi.fn().mockResolvedValue([]),
        assignInstrumentGroup: vi.fn(),
        clearInstrumentGroup: vi.fn(),
        createInstrumentGroup: vi.fn(),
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
        getCachedGroupInstruments: undefined,
      };
    });

    const { default: App } = await import("@/App");

    render(
      <MemoryRouter initialEntries={["/instrument/all"]}>
        <App />
      </MemoryRouter>,
    );

    await waitFor(() => expect(mockGetGroupInstruments).toHaveBeenCalledTimes(1));
    expect(mockGetGroupInstruments).toHaveBeenCalledWith("all");

    expect(await screen.findByRole("status", { name: /loading/i })).toBeInTheDocument();
    expect(screen.queryByTestId("instrument-table")).not.toBeInTheDocument();

    resolveInstruments!([
      {
        ticker: "FOO.L",
        name: "Foo Plc",
        grouping: "Technology",
        exchange: "L",
        currency: "GBP",
        units: 10,
        market_value_gbp: 1234.56,
        gain_gbp: 100.0,
        gain_pct: 8.81,
      } as InstrumentSummary,
    ]);

    const table = await screen.findByTestId("instrument-table");
    expect(within(table).getAllByText("FOO.L")).toHaveLength(1);
    expect(capturedRows[0]?.grouping).toBe("Technology");
    expect(screen.queryByRole("status", { name: /loading/i })).not.toBeInTheDocument();
  });

  it("loads /portfolio/all using the group portfolio endpoint", async () => {
    const mockGetPortfolio = vi.fn().mockResolvedValue({
      owner: "all",
      as_of: "2026-01-01",
      trades_this_month: 0,
      trades_remaining: 0,
      total_value_estimate_gbp: 0,
      accounts: [],
    } as Portfolio);
    const mockGetGroupPortfolio = vi.fn().mockResolvedValue({
      name: "At a glance",
      slug: "all",
      accounts: [],
      trades_this_month: 0,
      trades_remaining: 0,
    });
    const mockGetGroupAlpha = vi
      .fn()
      .mockResolvedValue({ alpha_vs_benchmark: 0 });
    const mockGetGroupTracking = vi.fn().mockResolvedValue({ tracking_error: 0 });
    const mockGetGroupMaxDrawdown = vi
      .fn()
      .mockResolvedValue({ max_drawdown: 0 });
    const mockGetGroupSector = vi.fn().mockResolvedValue([]);
    const mockGetGroupRegion = vi.fn().mockResolvedValue([]);
    const mockGetGroupMovers = vi
      .fn()
      .mockResolvedValue({ gainers: [], losers: [] });

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi
          .fn()
          .mockResolvedValue([{ owner: "alex", full_name: "Alex", accounts: [] }]),
        getGroups: vi
          .fn()
          .mockResolvedValue([{ slug: "all", name: "At a glance", members: ["alex"] }]),
        getPortfolio: mockGetPortfolio,
        getGroupPortfolio: mockGetGroupPortfolio,
        getGroupAlphaVsBenchmark: mockGetGroupAlpha,
        getGroupTrackingError: mockGetGroupTracking,
        getGroupMaxDrawdown: mockGetGroupMaxDrawdown,
        getGroupSectorContributions: mockGetGroupSector,
        getGroupRegionContributions: mockGetGroupRegion,
        getGroupMovers: mockGetGroupMovers,
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getCachedGroupInstruments: undefined,
        listInstrumentGroups: vi.fn().mockResolvedValue([]),
        listInstrumentGroupingDefinitions: vi.fn().mockResolvedValue([]),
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

    const { default: App } = await import("@/App");

    render(
      <MemoryRouter initialEntries={["/portfolio/all"]}>
        <App />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(mockGetGroupPortfolio).toHaveBeenCalledWith("all", {
        asOf: undefined,
      }),
    );
    expect(mockGetGroupPortfolio).toHaveBeenCalledTimes(1);
    expect(mockGetPortfolio).not.toHaveBeenCalled();
    expect(mockComplianceWarnings.mock.calls).toContainEqual([["alex"]]);
  });

  it("waits for groups before treating /portfolio/all as a group route", async () => {
    let resolveGroups:
      | ((groups: { slug: string; name: string; members: string[] }[]) => void)
      | undefined;

    const mockGetPortfolio = vi.fn().mockResolvedValue({
      owner: "all",
      as_of: "2026-01-01",
      trades_this_month: 0,
      trades_remaining: 0,
      total_value_estimate_gbp: 0,
      accounts: [],
    } as Portfolio);
    const mockGetGroupPortfolio = vi.fn().mockResolvedValue({
      name: "At a glance",
      slug: "all",
      accounts: [],
      trades_this_month: 0,
      trades_remaining: 0,
    });
    const groupsPromise = new Promise<
      { slug: string; name: string; members: string[] }[]
    >((resolve) => {
      resolveGroups = resolve;
    });

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi
          .fn()
          .mockResolvedValue([{ owner: "alex", full_name: "Alex", accounts: [] }]),
        getGroups: vi.fn().mockReturnValue(groupsPromise),
        getPortfolio: mockGetPortfolio,
        getGroupPortfolio: mockGetGroupPortfolio,
        getGroupAlphaVsBenchmark: vi
          .fn()
          .mockResolvedValue({ alpha_vs_benchmark: 0 }),
        getGroupTrackingError: vi.fn().mockResolvedValue({ tracking_error: 0 }),
        getGroupMaxDrawdown: vi.fn().mockResolvedValue({ max_drawdown: 0 }),
        getGroupSectorContributions: vi.fn().mockResolvedValue([]),
        getGroupRegionContributions: vi.fn().mockResolvedValue([]),
        getGroupMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getCachedGroupInstruments: undefined,
        listInstrumentGroups: vi.fn().mockResolvedValue([]),
        listInstrumentGroupingDefinitions: vi.fn().mockResolvedValue([]),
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

    const { default: App } = await import("@/App");

    render(
      <MemoryRouter initialEntries={["/portfolio/all"]}>
        <App />
      </MemoryRouter>,
    );

    expect(mockGetPortfolio).not.toHaveBeenCalled();
    expect(mockGetGroupPortfolio).toHaveBeenCalledWith("all", {
      asOf: undefined,
    });

    await act(async () => {
      resolveGroups?.([{ slug: "all", name: "At a glance", members: ["alex"] }]);
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(mockGetGroupPortfolio).toHaveBeenCalledWith("all", {
        asOf: undefined,
      }),
    );
    expect(mockGetPortfolio).not.toHaveBeenCalled();
    expect(mockComplianceWarnings.mock.calls).toContainEqual([["alex"]]);
  });

  it("does not fetch the legacy owner portfolio while owners resolve", async () => {
    window.history.pushState({}, "", "/portfolio/alice");

    let resolveOwners:
      | ((owners: { owner: string; accounts: unknown[] }[]) => void)
      | undefined;
    const ownersPromise = new Promise<{ owner: string; accounts: unknown[] }[]>(
      (resolve) => {
        resolveOwners = resolve;
      },
    );

    const mockGetPortfolio = vi.fn().mockResolvedValue({
      owner: "alice",
      as_of: "2026-01-01",
      trades_this_month: 0,
      trades_remaining: 0,
      total_value_estimate_gbp: 0,
      accounts: [],
    } as Portfolio);

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockReturnValue(ownersPromise),
        getGroups: vi.fn().mockResolvedValue([]),
        getPortfolio: mockGetPortfolio,
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getGroupPortfolio: vi.fn(),
        getGroupAlphaVsBenchmark: vi.fn(),
        getGroupTrackingError: vi.fn(),
        getGroupMaxDrawdown: vi.fn(),
        getGroupSectorContributions: vi.fn(),
        getGroupRegionContributions: vi.fn(),
        getGroupMovers: vi.fn(),
        getCachedGroupInstruments: undefined,
        listInstrumentGroups: vi.fn().mockResolvedValue([]),
        listInstrumentGroupingDefinitions: vi.fn().mockResolvedValue([]),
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

    const { default: App } = await import("@/App");

    render(
      <MemoryRouter initialEntries={["/portfolio/alice"]}>
        <App />
      </MemoryRouter>,
    );

    // The merged view owns portfolio loading; App must not start the legacy request.
    expect(mockGetPortfolio).not.toHaveBeenCalled();

    resolveOwners?.([]);
  });

  it("keeps owner navigation working without the legacy fetch", async () => {
    window.history.pushState({}, "", "/portfolio/alice");

    let resolveOwners:
      | ((owners: { owner: string; accounts: unknown[] }[]) => void)
      | undefined;
    const ownersPromise = new Promise<{ owner: string; accounts: unknown[] }[]>(
      (resolve) => {
        resolveOwners = resolve;
      },
    );

    const mockGetPortfolio = vi
      .fn()
      .mockImplementation((owner: string, opts?: { asOf?: string }) =>
        Promise.resolve({
          owner,
          as_of: opts?.asOf ?? "2026-01-01",
          trades_this_month: 0,
          trades_remaining: 0,
          total_value_estimate_gbp: 0,
          accounts: [],
        } as Portfolio),
      );

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockReturnValue(ownersPromise),
        getGroups: vi.fn().mockResolvedValue([]),
        getPortfolio: mockGetPortfolio,
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getGroupPortfolio: vi.fn(),
        getGroupAlphaVsBenchmark: vi.fn(),
        getGroupTrackingError: vi.fn(),
        getGroupMaxDrawdown: vi.fn(),
        getGroupSectorContributions: vi.fn(),
        getGroupRegionContributions: vi.fn(),
        getGroupMovers: vi.fn(),
        getCachedGroupInstruments: undefined,
        listInstrumentGroups: vi.fn().mockResolvedValue([]),
        listInstrumentGroupingDefinitions: vi.fn().mockResolvedValue([]),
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

    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");
    const router = createMemoryRouter(
      [
        {
          path: "*",
          element: (
            <configContext.Provider value={makeConfigValue({ configLoaded: false })}>
              <App />
            </configContext.Provider>
          ),
        },
      ],
      { initialEntries: ["/portfolio/alice"] },
    );

    render(<RouterProvider router={router} />);

    expect(mockGetPortfolio).not.toHaveBeenCalled();

    // Owner navigation remains independent of the pending owners request.
    await act(async () => {
      await router.navigate("/portfolio/bob");
    });

    expect(router.state.location.pathname).toBe("/portfolio/bob");

    resolveOwners?.([
      { owner: "alice", accounts: [] },
      { owner: "bob", accounts: [] },
    ]);
  }, 10_000);

  it("does not fetch an owner portfolio for a slug that resolves to a group once groups load", async () => {
    window.history.pushState({}, "", "/portfolio/kids");

    let resolveGroups:
      | ((groups: { slug: string; name: string; members: string[] }[]) => void)
      | undefined;
    const groupsPromise = new Promise<
      { slug: string; name: string; members: string[] }[]
    >((resolve) => {
      resolveGroups = resolve;
    });

    const mockGetPortfolio = vi.fn().mockResolvedValue({
      owner: "kids",
      as_of: "2026-01-01",
      trades_this_month: 0,
      trades_remaining: 0,
      total_value_estimate_gbp: 0,
      accounts: [],
    } as Portfolio);
    const mockGetGroupPortfolio = vi.fn().mockResolvedValue({
      name: "Kids",
      slug: "kids",
      accounts: [],
      trades_this_month: 0,
      trades_remaining: 0,
    });

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([]),
        getGroups: vi.fn().mockReturnValue(groupsPromise),
        getPortfolio: mockGetPortfolio,
        getGroupPortfolio: mockGetGroupPortfolio,
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getGroupAlphaVsBenchmark: vi.fn().mockResolvedValue({ alpha_vs_benchmark: 0 }),
        getGroupTrackingError: vi.fn().mockResolvedValue({ tracking_error: 0 }),
        getGroupMaxDrawdown: vi.fn().mockResolvedValue({ max_drawdown: 0 }),
        getGroupSectorContributions: vi.fn().mockResolvedValue([]),
        getGroupRegionContributions: vi.fn().mockResolvedValue([]),
        getGroupMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
        getCachedGroupInstruments: undefined,
        listInstrumentGroups: vi.fn().mockResolvedValue([]),
        listInstrumentGroupingDefinitions: vi.fn().mockResolvedValue([]),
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

    const { default: App } = await import("@/App");

    render(
      <MemoryRouter initialEntries={["/portfolio/kids"]}>
        <App />
      </MemoryRouter>,
    );

    await act(async () => {
      resolveGroups?.([{ slug: "kids", name: "Kids", members: [] }]);
      await Promise.resolve();
    });

    await waitFor(() => expect(mockGetGroupPortfolio).toHaveBeenCalledWith(
      "kids",
      { asOf: undefined },
    ));
    expect(mockGetPortfolio).not.toHaveBeenCalled();
  });

  it("renders timeseries editor when path is /timeseries", async () => {
    window.history.pushState({}, "", "/timeseries?ticker=ABC&exchange=L");

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([]),
        getGroups: vi.fn().mockResolvedValue([]),
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getGroupPortfolio: vi
          .fn()
          .mockResolvedValue({
            name: "Default",
            slug: "",
            accounts: [],
            trades_this_month: 0,
            trades_remaining: 0,
          }),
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
        searchInstruments: vi.fn().mockResolvedValue([]),
        getCachedGroupInstruments: undefined,
      };
    });

    const { default: App } = await import("@/App");

    render(
      <MemoryRouter initialEntries={["/timeseries?ticker=ABC&exchange=L"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: /time series/i }),
    ).toBeInTheDocument();
  });

  it("renders data admin when path is /dataadmin", async () => {
    window.history.pushState({}, "", "/dataadmin");

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([]),
        getGroups: vi.fn().mockResolvedValue([]),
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
        listTimeseries: vi.fn().mockResolvedValue([]),
        listTimeseriesScan: vi.fn().mockResolvedValue({ data: [], warming: false }),
        refetchTimeseries: vi.fn(),
        rebuildTimeseriesCache: vi.fn(),
      };
    });

    const { default: App } = await import("@/App");

    render(
      <MemoryRouter initialEntries={["/dataadmin"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Data Admin" })
    ).toBeInTheDocument();
  });

  it.each([
    ["/allocation?group=family&owner=alex&view=sector", "@/pages/AllocationCharts"],
    ["/strategy?owner=alex", "@/pages/Strategy"],
    ["/transactions?owner=alex&account=isa", "@/components/TransactionsPage"],
  ])("opens %s on its Asset Mix tab with the parameters intact (#12005)", async (entry, page) => {
    const ShowUrl = () => {
      const { pathname, search } = useLocation();
      return <div data-testid="asset-mix-tab">{pathname + search}</div>;
    };
    vi.doMock(page, () =>
      page.endsWith("TransactionsPage") ? { TransactionsPage: ShowUrl } : { default: ShowUrl },
    );
    vi.doMock("@/api", async () => ({
      ...(await vi.importActual<typeof import("@/api")>("@/api")),
      getOwners: vi.fn().mockResolvedValue([]),
      getGroups: vi.fn().mockResolvedValue([]),
    }));
    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");

    render(
      <configContext.Provider value={makeConfigValue()}>
        <MemoryRouter initialEntries={[entry]}>
          <App />
        </MemoryRouter>
      </configContext.Provider>,
    );

    expect(await screen.findByTestId("asset-mix-tab")).toHaveTextContent(entry);
  });

  it.each([true, false])(
    "sends the retired /trail URL to the Dashboard (family MVP %s, #12194)",
    async (familyMvpEnabled) => {
      vi.doMock("@/api", async () => ({
        ...(await vi.importActual<typeof import("@/api")>("@/api")),
        getOwners: vi.fn().mockResolvedValue([]),
        getGroups: vi.fn().mockResolvedValue([]),
      }));
      const { default: App } = await import("@/App");
      const { configContext } = await import("@/ConfigContext");
      const router = createMemoryRouter(
        [{ path: "*", element: <App /> }],
        { initialEntries: ["/trail"] },
      );

      render(
        <configContext.Provider value={makeConfigValue({ familyMvpEnabled })}>
          <RouterProvider router={router} />
        </configContext.Provider>,
      );

      await waitFor(() => expect(router.state.location.pathname).toBe("/"));
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(router.state.location.pathname).toBe("/");
    },
  );

  it("opens an advanced page from its URL while the menu is simple (#12077)", async () => {
    vi.doMock("@/pages/ScenarioTester", () => ({
      default: () => <div data-testid="scenario-page" />,
    }));
    vi.doMock("@/api", async () => ({
      ...(await vi.importActual<typeof import("@/api")>("@/api")),
      getOwners: vi.fn().mockResolvedValue([]),
      getGroups: vi.fn().mockResolvedValue([]),
    }));
    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");
    const { saveMenuView } = await import("@/lib/menuView");
    saveMenuView("simple");

    render(
      <configContext.Provider value={makeConfigValue()}>
        <MemoryRouter initialEntries={["/scenario"]}>
          <App />
        </MemoryRouter>
      </configContext.Provider>,
    );

    expect(await screen.findByTestId("scenario-page")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Advanced" })).not.toBeChecked();
    localStorage.clear();
  });

  it("renders the holdings entry screen at /input without the Asset Mix tabs (#12032)", async () => {
    vi.doMock("@/components/TransactionsPage", () => ({
      TransactionsPage: ({ inputOnly }: { inputOnly?: boolean }) => (
        <div data-testid="holdings-input">{String(inputOnly)}</div>
      ),
    }));
    vi.doMock("@/api", async () => ({
      ...(await vi.importActual<typeof import("@/api")>("@/api")),
      getOwners: vi.fn().mockResolvedValue([]),
      getGroups: vi.fn().mockResolvedValue([]),
    }));
    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");

    render(
      <configContext.Provider value={makeConfigValue()}>
        <MemoryRouter initialEntries={["/input?owner=alex"]}>
          <App />
        </MemoryRouter>
      </configContext.Provider>,
    );

    expect(await screen.findByTestId("holdings-input")).toHaveTextContent("true");
    expect(screen.queryByRole("link", { name: "Target" })).toBeNull();
  });

  it("still renders the classify page at /strategy/classify (#12005)", async () => {
    vi.doMock("@/pages/ClassifyHoldings", () => ({
      default: () => <div data-testid="classify-holdings" />,
    }));
    vi.doMock("@/api", async () => ({
      ...(await vi.importActual<typeof import("@/api")>("@/api")),
      getOwners: vi.fn().mockResolvedValue([]),
      getGroups: vi.fn().mockResolvedValue([]),
    }));
    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");

    render(
      <configContext.Provider value={makeConfigValue()}>
        <MemoryRouter initialEntries={["/strategy/classify?owner=alex"]}>
          <App />
        </MemoryRouter>
      </configContext.Provider>,
    );

    expect(await screen.findByTestId("classify-holdings")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Target" })).toBeNull();
  });

  it("hides disabled tabs and explains disabled deep links", async () => {
    window.history.pushState({}, "", "/movers");

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([]),
        getGroups: vi.fn().mockResolvedValue([]),
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getPortfolio: vi.fn(),
        refreshPrices: vi.fn(),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [] }),
        getTimeseries: vi.fn().mockResolvedValue([]),
        saveTimeseries: vi.fn(),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getTopMovers: vi
          .fn()
          .mockResolvedValue({ gainers: [], losers: [] }),
        listTimeseries: vi.fn().mockResolvedValue([]),
        listTimeseriesScan: vi.fn().mockResolvedValue({ data: [], warming: false }),
        refetchTimeseries: vi.fn(),
        rebuildTimeseriesCache: vi.fn(),
      };
    });

    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");

    render(
      <configContext.Provider value={makeConfigValue({ tabs: { ...makeConfigValue().tabs, movers: false } })}>
        <MemoryRouter initialEntries={["/movers"]}>
          <App />
        </MemoryRouter>
      </configContext.Provider>,
    );

    expect(screen.queryByRole("link", { name: /movers/i })).toBeNull();
    expect(
      await screen.findByText("This page is switched off for this application."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Return home" })).toBeInTheDocument();
  });

  it("shows a not-found page and keeps the URL for an unknown path (#12200)", async () => {
    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");

    render(
      <configContext.Provider value={makeConfigValue()}>
        <MemoryRouter initialEntries={["/zzz-not-a-page"]}>
          <App />
          <LocationDisplay />
        </MemoryRouter>
      </configContext.Provider>,
    );

    expect(await screen.findByTestId("not-found-page")).toHaveTextContent(
      "There's no page at /zzz-not-a-page",
    );
    expect(screen.getByTestId("location-display")).toHaveTextContent("/zzz-not-a-page");
  });

  it("keeps unknown research owner slugs without redirecting", async () => {
    window.history.pushState({}, "", "/research/MSFT");

    const locationUpdates: string[] = [];
    function LocationListener() {
      const location = useLocation();
      useEffect(() => {
        locationUpdates.push(`${location.pathname}${location.search}`);
      }, [location.pathname, location.search]);
      return null;
    }

    const mockGetOwners = vi
      .fn()
      .mockResolvedValue([{ owner: "alice", accounts: [] }]);
    const mockGetGroups = vi.fn().mockResolvedValue([]);
    const mockGetPortfolio = vi
      .fn()
      .mockRejectedValue(new Error("Owner not found"));
    const mockGetCompliance = vi.fn().mockResolvedValue({
      owner: "steve",
      warnings: [],
      trade_counts: {},
    });

    mockTradingSignals.mockResolvedValue([]);

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: mockGetOwners,
        getGroups: mockGetGroups,
        getPortfolio: mockGetPortfolio,
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getGroupPortfolio: vi.fn(),
        getGroupAlphaVsBenchmark: vi.fn(),
        getGroupTrackingError: vi.fn(),
        getGroupMaxDrawdown: vi.fn(),
        getGroupSectorContributions: vi.fn(),
        getGroupRegionContributions: vi.fn(),
        getGroupMovers: vi.fn(),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: mockGetCompliance,
        complianceForOwner: mockGetCompliance,
        getTimeseries: vi.fn().mockResolvedValue([]),
        saveTimeseries: vi.fn(),
        refetchTimeseries: vi.fn(),
        rebuildTimeseriesCache: vi.fn(),
        listTimeseries: vi.fn().mockResolvedValue([]),
        listTimeseriesScan: vi.fn().mockResolvedValue({ data: [], warming: false }),
        getTradingSignals: mockTradingSignals,
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
      };
    });

    vi.doMock("@/pages/InstrumentResearch", () => ({
      __esModule: true,
      default: () => (
        <div>
          <Link to="/portfolio/steve">Steve – HSA</Link>
        </div>
      ),
    }));

    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");

    const user = userEvent.setup();

    render(
      <configContext.Provider value={makeConfigValue()}>
        <MemoryRouter initialEntries={["/research/MSFT"]}>
          <LocationListener />
          <App />
        </MemoryRouter>
      </configContext.Provider>,
    );

    await user.click(await screen.findByRole("link", { name: /steve/i }));

    await waitFor(() =>
      expect(locationUpdates.at(-1)).toBe("/?owner=steve"),
    );

    expect(locationUpdates).not.toContain("/portfolio/alice");
    expect(mockGetPortfolio).not.toHaveBeenCalled();
  });

  it("stays on the portfolio route when switching owners from the portfolio page", async () => {
    window.history.pushState({}, "", "/portfolio/alice");

    const locationUpdates: string[] = [];

    function LocationListener() {
      const location = useLocation();
      useEffect(() => {
        locationUpdates.push(location.pathname);
      }, [location.pathname]);
      return null;
    }

    const mockGetOwners = vi
      .fn()
      .mockResolvedValue([
        { owner: "alice", accounts: [] },
        { owner: "bob", accounts: [] },
      ]);
    const mockGetGroups = vi.fn().mockResolvedValue([]);
    const mockGetPortfolio = vi.fn().mockImplementation((owner: string) =>
      Promise.resolve({
        owner,
        as_of: "2024-01-01T00:00:00.000Z",
        trades_this_month: 0,
        trades_remaining: 0,
        total_value_estimate_gbp: 0,
        accounts: [],
      }),
    );
    const mockGetCompliance = vi.fn().mockResolvedValue({
      owner: "",
      warnings: [],
      trade_counts: {},
    });
    const mockComplianceForOwner = vi.fn().mockResolvedValue({
      owner: "",
      warnings: [],
      trade_counts: {},
    });
    const mockGetValueAtRisk = vi.fn().mockResolvedValue({ var: {} });
    const mockGetVarBreakdown = vi.fn().mockResolvedValue([]);
    const mockRecomputeValueAtRisk = vi.fn();

    mockTradingSignals.mockResolvedValue([]);

    vi.doMock("@/components/PerformanceDashboard", () => ({
      __esModule: true,
      default: () => <div data-testid="performance-dashboard" />,
    }));

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: mockGetOwners,
        getGroups: mockGetGroups,
        getPortfolio: mockGetPortfolio,
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getGroupPortfolio: vi.fn(),
        getGroupAlphaVsBenchmark: vi.fn(),
        getGroupTrackingError: vi.fn(),
        getGroupMaxDrawdown: vi.fn(),
        getGroupSectorContributions: vi.fn(),
        getGroupRegionContributions: vi.fn(),
        getGroupMovers: vi.fn(),
        getCachedGroupInstruments: undefined,
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: mockGetCompliance,
        complianceForOwner: mockComplianceForOwner,
        getTimeseries: vi.fn().mockResolvedValue([]),
        saveTimeseries: vi.fn(),
        refetchTimeseries: vi.fn(),
        rebuildTimeseriesCache: vi.fn(),
        listTimeseries: vi.fn().mockResolvedValue([]),
        listTimeseriesScan: vi.fn().mockResolvedValue({ data: [], warming: false }),
        listInstrumentMetadata: vi.fn().mockResolvedValue([]),
        listInstrumentMetadataScan: vi.fn().mockResolvedValue({ data: [], warming: false }),
        listInstrumentGroups: vi.fn().mockResolvedValue([]),
        listInstrumentGroupingDefinitions: vi.fn().mockResolvedValue([]),
        assignInstrumentGroup: vi.fn(),
        clearInstrumentGroup: vi.fn(),
        createInstrumentGroup: vi.fn(),
        getTradingSignals: mockTradingSignals,
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
        getValueAtRisk: mockGetValueAtRisk,
        recomputeValueAtRisk: mockRecomputeValueAtRisk,
        getVarBreakdown: mockGetVarBreakdown,
      };
    });

    const { default: App } = await import("@/App");

    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={["/portfolio/alice"]}>
        <LocationListener />
        <App />
      </MemoryRouter>,
    );

    const ownerSelectorContainer = await screen.findByTestId(
      "portfolio-owner-selector",
    );
    const portfolioSelector = within(ownerSelectorContainer).getByLabelText(/account holder/i);
    await waitFor(() => {
      expect((portfolioSelector as HTMLSelectElement).options.length).toBeGreaterThan(1);
    });
    await user.selectOptions(portfolioSelector as HTMLSelectElement, "bob");

    expect(mockGetPortfolio).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(locationUpdates.at(-1)?.startsWith("/portfolio")).toBe(true),
    );
    expect(locationUpdates.some((path) => path.startsWith("/performance"))).toBe(false);
  });

  it("renders a single owner selector on the portfolio page", async () => {
    window.history.pushState({}, "", "/portfolio/alice");

    const mockGetOwners = vi.fn().mockResolvedValue([
      { owner: "alice", accounts: [] },
      { owner: "bob", accounts: [] },
    ]);

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: mockGetOwners,
        getGroups: vi.fn().mockResolvedValue([]),
        getPortfolio: vi.fn().mockResolvedValue({
          owner: "alice",
          as_of: "2024-01-01T00:00:00.000Z",
          trades_this_month: 0,
          trades_remaining: 0,
          total_value_estimate_gbp: 0,
          accounts: [],
        }),
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi.fn().mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        complianceForOwner: vi.fn().mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
      };
    });

    const { default: App } = await import("@/App");
    render(
      <MemoryRouter initialEntries={["/portfolio/alice"]}>
        <App />
      </MemoryRouter>,
    );

    await screen.findByTestId("portfolio-owner-selector");
    await waitFor(() => {
      expect(screen.queryAllByTestId("portfolio-owner-selector")).toHaveLength(1);
    });
  });

  it("canonicalizes a legacy owner URL without rendering the old owner selector", async () => {
    // Regression test for https://github.com/leonarduk/allotmint/issues/2653
    window.history.pushState({}, "", "/portfolio/alice");

    const mockGetOwners = vi
      .fn()
      .mockResolvedValue([
        { owner: "alice", accounts: [] },
        { owner: "bob", accounts: [] },
      ]);
    const mockGetPortfolio = vi.fn().mockImplementation((owner: string) =>
      Promise.resolve({
        owner,
        as_of: "2024-01-01T00:00:00.000Z",
        trades_this_month: 0,
        trades_remaining: 0,
        total_value_estimate_gbp: 0,
        accounts: [],
      }),
    );

    mockTradingSignals.mockResolvedValue([]);

    vi.doMock("@/components/PerformanceDashboard", () => ({
      __esModule: true,
      default: () => <div data-testid="performance-dashboard" />,
    }));

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: mockGetOwners,
        getGroups: vi.fn().mockResolvedValue([]),
        getPortfolio: mockGetPortfolio,
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getGroupPortfolio: vi.fn(),
        getGroupAlphaVsBenchmark: vi.fn(),
        getGroupTrackingError: vi.fn(),
        getGroupMaxDrawdown: vi.fn(),
        getGroupSectorContributions: vi.fn(),
        getGroupRegionContributions: vi.fn(),
        getGroupMovers: vi.fn(),
        getCachedGroupInstruments: undefined,
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi.fn().mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        complianceForOwner: vi.fn().mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTimeseries: vi.fn().mockResolvedValue([]),
        saveTimeseries: vi.fn(),
        refetchTimeseries: vi.fn(),
        rebuildTimeseriesCache: vi.fn(),
        listTimeseries: vi.fn().mockResolvedValue([]),
        listTimeseriesScan: vi.fn().mockResolvedValue({ data: [], warming: false }),
        listInstrumentMetadata: vi.fn().mockResolvedValue([]),
        listInstrumentMetadataScan: vi.fn().mockResolvedValue({ data: [], warming: false }),
        listInstrumentGroups: vi.fn().mockResolvedValue([]),
        listInstrumentGroupingDefinitions: vi.fn().mockResolvedValue([]),
        assignInstrumentGroup: vi.fn(),
        clearInstrumentGroup: vi.fn(),
        createInstrumentGroup: vi.fn(),
        getTradingSignals: mockTradingSignals,
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
        getValueAtRisk: vi.fn().mockResolvedValue({ var: {} }),
        recomputeValueAtRisk: vi.fn(),
        getVarBreakdown: vi.fn().mockResolvedValue([]),
      };
    });

    // Use the real useNavigate so handleOwnerSelectPortfolio can navigate to
    // /?owner=bob when the user changes the owner selector.
    vi.doMock("react-router-dom", async () =>
      vi.importActual<typeof import("react-router-dom")>("react-router-dom"),
    );

    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");
    const router = createMemoryRouter(
      [{ path: "*", element: <configContext.Provider value={makeConfigValue()}><App /></configContext.Provider> }],
      { initialEntries: ["/portfolio/alice"] },
    );

    render(<RouterProvider router={router} />);

    await waitFor(() =>
      expect(screen.getByTestId("active-route-marker")).toHaveAttribute(
        "data-pathname",
        "/",
      ),
    );
    expect(router.state.location.search).toBe("?owner=alice");
    expect(screen.queryByTestId("portfolio-owner-selector")).not.toBeInTheDocument();
    expect(mockGetPortfolio).not.toHaveBeenCalled();
    expect(
      screen.getByTestId("active-route-marker").getAttribute("data-pathname")?.startsWith("/performance"),
    ).toBe(false);
  });

  it("redirects /portfolio to the first owner when multiple owners are available", async () => {
    window.history.pushState({}, "", "/portfolio");

    const mockGetOwners = vi.fn().mockResolvedValue([
      { owner: "alice", accounts: [] },
      { owner: "bob", accounts: [] },
    ]);
    const mockGetPortfolio = vi.fn().mockResolvedValue({
      owner: "alice",
      as_of: "2024-01-01T00:00:00.000Z",
      trades_this_month: 0,
      trades_remaining: 0,
      total_value_estimate_gbp: 0,
      accounts: [],
    });

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: mockGetOwners,
        getGroups: vi.fn().mockResolvedValue([]),
        getPortfolio: mockGetPortfolio,
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        complianceForOwner: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
      };
    });

    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");

    const router = createMemoryRouter(
      [{ path: "*", element: <configContext.Provider value={makeConfigValue()}><App /></configContext.Provider> }],
      { initialEntries: ["/portfolio"] },
    );

    render(<RouterProvider router={router} />);

    await waitFor(() => expect(router.state.location.pathname).toBe("/portfolio/alice"));
    expect(mockGetPortfolio).not.toHaveBeenCalled();
  });

  it("redirects /portfolio to the owner matching the logged-in user's email, not the first owner", async () => {
    window.history.pushState({}, "", "/portfolio");

    const mockGetOwners = vi.fn().mockResolvedValue([
      { owner: "alice", accounts: [], email: "alice@example.com" },
      { owner: "bob", accounts: [], email: "bob@example.com" },
    ]);
    const mockGetPortfolio = vi.fn().mockResolvedValue({
      owner: "bob",
      as_of: "2024-01-01T00:00:00.000Z",
      trades_this_month: 0,
      trades_remaining: 0,
      total_value_estimate_gbp: 0,
      accounts: [],
    });

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: mockGetOwners,
        getGroups: vi.fn().mockResolvedValue([]),
        getPortfolio: mockGetPortfolio,
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        complianceForOwner: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
      };
    });

    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");
    const { AuthContext } = await import("@/AuthContext");

    const router = createMemoryRouter(
      [
        {
          path: "*",
          element: (
            <configContext.Provider value={makeConfigValue()}>
              <AuthContext.Provider
                value={{ user: { email: "bob@example.com" }, setUser: vi.fn() }}
              >
                <App />
              </AuthContext.Provider>
            </configContext.Provider>
          ),
        },
      ],
      { initialEntries: ["/portfolio"] },
    );

    render(<RouterProvider router={router} />);

    await waitFor(() => expect(router.state.location.pathname).toBe("/portfolio/bob"));
    expect(mockGetPortfolio).not.toHaveBeenCalled();
  });

  it("redirects /performance to the first owner when there are no groups (#7214)", async () => {
    window.history.pushState({}, "", "/performance");

    const mockGetOwners = vi.fn().mockResolvedValue([
      { owner: "alice", accounts: [] },
      { owner: "bob", accounts: [] },
    ]);
    const mockPerformanceDashboard = vi.fn(
      ({ owner }: { owner: string }) => <div data-testid="performance-dashboard">{owner}</div>,
    );

    vi.doMock("@/components/PerformanceDashboard", () => ({
      __esModule: true,
      default: mockPerformanceDashboard,
    }));

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: mockGetOwners,
        getGroups: vi.fn().mockResolvedValue([]),
        getPortfolio: vi.fn().mockResolvedValue({
          owner: "alice",
          as_of: "2024-01-01T00:00:00.000Z",
          trades_this_month: 0,
          trades_remaining: 0,
          total_value_estimate_gbp: 0,
          accounts: [],
        }),
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        complianceForOwner: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
      };
    });

    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");

    const router = createMemoryRouter(
      [{ path: "*", element: <configContext.Provider value={makeConfigValue()}><App /></configContext.Provider> }],
      { initialEntries: ["/performance"] },
    );

    render(<RouterProvider router={router} />);

    await waitFor(() => expect(router.state.location.pathname).toBe("/performance/alice"));
    await waitFor(() => expect(screen.getByTestId("performance-dashboard")).toHaveTextContent("alice"));
    expect(router.state.location.pathname.startsWith("/portfolio")).toBe(false);
  });

  it("stays on /portfolio when no owners are available", async () => {
    window.history.pushState({}, "", "/portfolio");
    const locationUpdates: string[] = [];

    function LocationListener() {
      const location = useLocation();
      useEffect(() => {
        locationUpdates.push(location.pathname);
      }, [location.pathname]);
      return null;
    }

    const mockGetPortfolio = vi.fn();

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([]),
        getGroups: vi.fn().mockResolvedValue([]),
        getPortfolio: mockGetPortfolio,
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        complianceForOwner: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
      };
    });

    const { default: App } = await import("@/App");

    render(
      <MemoryRouter initialEntries={["/portfolio"]}>
        <LocationListener />
        <App />
      </MemoryRouter>,
    );

    await waitFor(() => expect(locationUpdates[0]).toBe("/portfolio"));
    expect(locationUpdates).not.toContain("/portfolio/alice");
    expect(mockGetPortfolio).not.toHaveBeenCalled();
  });

  it("stays on /performance when no owners are available", async () => {
    window.history.pushState({}, "", "/performance");
    const locationUpdates: string[] = [];

    function LocationListener() {
      const location = useLocation();
      useEffect(() => {
        locationUpdates.push(location.pathname);
      }, [location.pathname]);
      return null;
    }

    vi.doMock("@/components/PerformanceDashboard", () => ({
      __esModule: true,
      default: () => <div data-testid="performance-dashboard" />,
    }));

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([]),
        getGroups: vi.fn().mockResolvedValue([]),
        getPortfolio: vi.fn(),
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        complianceForOwner: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
      };
    });

    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");

    render(
      <configContext.Provider value={makeConfigValue()}>
        <MemoryRouter initialEntries={["/performance"]}>
          <LocationListener />
          <App />
        </MemoryRouter>
      </configContext.Provider>,
    );

    await waitFor(() => expect(locationUpdates[0]).toBe("/performance"));
    expect(locationUpdates).not.toContain("/performance/alice");
    // PerformanceDashboard is lazy — use findByTestId to await Suspense resolution
    expect(await screen.findByTestId("performance-dashboard")).toBeInTheDocument();
  });

  it("redirects once owners load asynchronously on owner-root routes", async () => {
    window.history.pushState({}, "", "/portfolio");
    const locationUpdates: string[] = [];

    function LocationListener() {
      const location = useLocation();
      useEffect(() => {
        locationUpdates.push(location.pathname);
      }, [location.pathname]);
      return null;
    }

    let resolveOwners: ((owners: Array<{ owner: string; accounts: never[] }>) => void) | null =
      null;
    const mockGetOwners = vi.fn().mockImplementation(
      () =>
        new Promise<Array<{ owner: string; accounts: never[] }>>((resolve) => {
          resolveOwners = resolve;
        }),
    );
    const mockGetPortfolio = vi.fn().mockResolvedValue({
      owner: "alice",
      as_of: "2024-01-01T00:00:00.000Z",
      trades_this_month: 0,
      trades_remaining: 0,
      total_value_estimate_gbp: 0,
      accounts: [],
    });

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: mockGetOwners,
        getGroups: vi.fn().mockResolvedValue([]),
        getPortfolio: mockGetPortfolio,
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        complianceForOwner: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
      };
    });

    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");

    render(
      <configContext.Provider value={makeConfigValue()}>
        <MemoryRouter initialEntries={["/portfolio"]}>
          <LocationListener />
          <App />
        </MemoryRouter>
      </configContext.Provider>,
    );

    await waitFor(() => expect(locationUpdates.at(-1)).toBe("/portfolio"));
    expect(mockGetPortfolio).not.toHaveBeenCalled();

    await act(async () => {
      resolveOwners?.([{ owner: "alice", accounts: [] }]);
    });

    await waitFor(() => expect(locationUpdates).toContain("/portfolio/alice"));
    expect(locationUpdates.filter((path) => path === "/portfolio/alice")).toHaveLength(1);
    expect(mockGetPortfolio).not.toHaveBeenCalled();
  });

  it("redirects once owners load asynchronously on /performance root when there are no groups", async () => {
    window.history.pushState({}, "", "/performance");
    const locationUpdates: string[] = [];

    function LocationListener() {
      const location = useLocation();
      useEffect(() => {
        locationUpdates.push(location.pathname);
      }, [location.pathname]);
      return null;
    }

    let resolveOwners: ((owners: Array<{ owner: string; accounts: never[] }>) => void) | null =
      null;
    const mockGetOwners = vi.fn().mockImplementation(
      () =>
        new Promise<Array<{ owner: string; accounts: never[] }>>((resolve) => {
          resolveOwners = resolve;
        }),
    );

    vi.doMock("@/components/PerformanceDashboard", () => ({
      __esModule: true,
      default: ({ owner }: { owner: string }) => <div data-testid="performance-dashboard">{owner}</div>,
    }));

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: mockGetOwners,
        getGroups: vi.fn().mockResolvedValue([]),
        getPortfolio: vi.fn(),
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        complianceForOwner: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
      };
    });

    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");

    render(
      <configContext.Provider value={makeConfigValue()}>
        <MemoryRouter initialEntries={["/performance"]}>
          <LocationListener />
          <App />
        </MemoryRouter>
      </configContext.Provider>,
    );

    await waitFor(() => expect(locationUpdates.at(-1)).toBe("/performance"));

    await act(async () => {
      resolveOwners?.([{ owner: "alice", accounts: [] }]);
    });

    await waitFor(() => expect(locationUpdates).toContain("/performance/alice"));
    expect(locationUpdates.filter((path) => path === "/performance/alice")).toHaveLength(1);
    await waitFor(() =>
      expect(screen.getByTestId("performance-dashboard")).toHaveTextContent("alice"),
    );
  });

  it("keeps explicit /portfolio/:owner routes stable without overriding selected owner", async () => {
    window.history.pushState({}, "", "/portfolio/bob");
    const locationUpdates: string[] = [];

    function LocationListener() {
      const location = useLocation();
      useEffect(() => {
        locationUpdates.push(location.pathname);
      }, [location.pathname]);
      return null;
    }

    const mockGetPortfolio = vi.fn().mockResolvedValue({
      owner: "bob",
      as_of: "2024-01-01T00:00:00.000Z",
      trades_this_month: 0,
      trades_remaining: 0,
      total_value_estimate_gbp: 0,
      accounts: [],
    });

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([
          { owner: "alice", accounts: [] },
          { owner: "bob", accounts: [] },
        ]),
        getGroups: vi.fn().mockResolvedValue([]),
        getPortfolio: mockGetPortfolio,
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        complianceForOwner: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
      };
    });

    const { default: App } = await import("@/App");

    render(
      <MemoryRouter initialEntries={["/portfolio/bob"]}>
        <LocationListener />
        <App />
      </MemoryRouter>,
    );

    expect(mockGetPortfolio).not.toHaveBeenCalled();
    expect(locationUpdates).toContain("/portfolio/bob");
    expect(locationUpdates).not.toContain("/portfolio/alice");
  });

  it("keeps explicit /performance/:owner routes stable without overriding selected owner", async () => {
    window.history.pushState({}, "", "/performance/bob");
    const locationUpdates: string[] = [];

    function LocationListener() {
      const location = useLocation();
      useEffect(() => {
        locationUpdates.push(location.pathname);
      }, [location.pathname]);
      return null;
    }

    vi.doMock("@/components/PerformanceDashboard", () => ({
      __esModule: true,
      default: ({ owner }: { owner: string }) => <div data-testid="performance-dashboard">{owner}</div>,
    }));

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([
          { owner: "alice", accounts: [] },
          { owner: "bob", accounts: [] },
        ]),
        getGroups: vi.fn().mockResolvedValue([]),
        getPortfolio: vi.fn(),
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        complianceForOwner: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
      };
    });

    const { default: App } = await import("@/App");

    render(
      <MemoryRouter initialEntries={["/performance/bob"]}>
        <LocationListener />
        <App />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("performance-dashboard")).toHaveTextContent("bob"),
    );
    expect(locationUpdates).toContain("/performance/bob");
    expect(locationUpdates).not.toContain("/performance/alice");
  });

  it("scopes /performance?group=all to the group instead of redirecting to an owner (#7228)", async () => {
    window.history.pushState({}, "", "/performance?group=all");
    const locationUpdates: string[] = [];

    function LocationListener() {
      const location = useLocation();
      useEffect(() => {
        locationUpdates.push(`${location.pathname}${location.search}`);
      }, [location.pathname, location.search]);
      return null;
    }

    vi.doMock("@/components/PerformanceDashboard", () => ({
      __esModule: true,
      default: ({ owner, group }: { owner: string | null; group: string | null }) => (
        <div data-testid="performance-dashboard">{`owner:${owner ?? ""}|group:${group ?? ""}`}</div>
      ),
    }));

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([
          { owner: "alice", accounts: [] },
          { owner: "bob", accounts: [] },
        ]),
        getGroups: vi.fn().mockResolvedValue([
          { slug: "all", name: "At a glance", members: ["alice", "bob"] },
        ]),
        getPortfolio: vi.fn(),
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        complianceForOwner: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
      };
    });

    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");

    render(
      <MemoryRouter initialEntries={["/performance?group=all"]}>
        <LocationListener />
        <configContext.Provider value={makeConfigValue()}>
          <App />
        </configContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("performance-dashboard")).toHaveTextContent(
        "owner:|group:all",
      ),
    );
    // Never redirected onto an owner-scoped path.
    expect(locationUpdates.every((path) => !path.startsWith("/performance/"))).toBe(
      true,
    );
    expect(locationUpdates).toContain("/performance?group=all");
  });

  it("redirects a bare /performance to the household group view when groups exist (#7214)", async () => {
    window.history.pushState({}, "", "/performance");
    const locationUpdates: string[] = [];

    function LocationListener() {
      const location = useLocation();
      useEffect(() => {
        locationUpdates.push(`${location.pathname}${location.search}`);
      }, [location.pathname, location.search]);
      return null;
    }

    vi.doMock("@/components/PerformanceDashboard", () => ({
      __esModule: true,
      default: ({ owner, group }: { owner: string | null; group: string | null }) => (
        <div data-testid="performance-dashboard">{`owner:${owner ?? ""}|group:${group ?? ""}`}</div>
      ),
    }));

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([
          { owner: "alice", accounts: [] },
          { owner: "bob", accounts: [] },
        ]),
        getGroups: vi.fn().mockResolvedValue([
          { slug: "all", name: "At a glance", members: ["alice", "bob"] },
          { slug: "adults", name: "Adults", members: ["bob"] },
        ]),
        getPortfolio: vi.fn(),
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        complianceForOwner: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
      };
    });

    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");

    render(
      <MemoryRouter initialEntries={["/performance"]}>
        <LocationListener />
        <configContext.Provider value={makeConfigValue()}>
          <App />
        </configContext.Provider>
      </MemoryRouter>,
    );

    await waitFor(() => expect(locationUpdates).toContain("/performance?group=all"));
    await waitFor(() =>
      expect(screen.getByTestId("performance-dashboard")).toHaveTextContent(
        "owner:|group:all",
      ),
    );
    expect(locationUpdates.at(-1)).toBe("/performance?group=all");
    expect(locationUpdates.every((path) => !path.startsWith("/performance/"))).toBe(
      true,
    );
  });

  it("does not land a bare /performance on an owner when owners load before groups (#7214)", async () => {
    window.history.pushState({}, "", "/performance");
    const locationUpdates: string[] = [];

    function LocationListener() {
      const location = useLocation();
      useEffect(() => {
        locationUpdates.push(`${location.pathname}${location.search}`);
      }, [location.pathname, location.search]);
      return null;
    }

    let resolveGroups:
      | ((groups: Array<{ slug: string; name: string; members: string[] }>) => void)
      | null = null;
    const mockGetGroups = vi.fn().mockImplementation(
      () =>
        new Promise<Array<{ slug: string; name: string; members: string[] }>>((resolve) => {
          resolveGroups = resolve;
        }),
    );
    const mockPerformanceDashboard = vi.fn(
      ({ owner, group }: { owner: string | null; group: string | null }) => (
        <div data-testid="performance-dashboard">{`owner:${owner ?? ""}|group:${group ?? ""}`}</div>
      ),
    );

    vi.doMock("@/components/PerformanceDashboard", () => ({
      __esModule: true,
      default: mockPerformanceDashboard,
    }));

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([{ owner: "alice", accounts: [] }]),
        getGroups: mockGetGroups,
        getPortfolio: vi.fn(),
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        complianceForOwner: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
      };
    });

    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");

    render(
      <configContext.Provider value={makeConfigValue()}>
        <MemoryRouter initialEntries={["/performance"]}>
          <LocationListener />
          <App />
        </MemoryRouter>
      </configContext.Provider>,
    );

    await waitFor(() => expect(mockGetGroups).toHaveBeenCalled());
    // Owners have loaded but /groups has not: stay put, and never hand the
    // dashboard the auto-selected owner.
    await waitFor(() => expect(locationUpdates.at(-1)).toBe("/performance"));
    expect(
      mockPerformanceDashboard.mock.calls.every(([props]) => !props.owner),
    ).toBe(true);

    await act(async () => {
      resolveGroups?.([{ slug: "all", name: "At a glance", members: ["alice"] }]);
    });

    await waitFor(() => expect(locationUpdates.at(-1)).toBe("/performance?group=all"));
    expect(locationUpdates.every((path) => !path.startsWith("/performance/"))).toBe(
      true,
    );
  });

  it("allows navigation to enabled tabs", async () => {
    window.history.pushState({}, "", "/movers");

    mockTradingSignals.mockResolvedValue([]);

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([]),
        getGroups: vi.fn().mockResolvedValue([]),
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getPortfolio: vi.fn(),
        refreshPrices: vi.fn(),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [] }),
        getTimeseries: vi.fn().mockResolvedValue([]),
        saveTimeseries: vi.fn(),
        getTradingSignals: mockTradingSignals,
        getTopMovers: vi
          .fn()
          .mockResolvedValue({ gainers: [], losers: [] }),
        getGroupMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
        listTimeseries: vi.fn().mockResolvedValue([]),
        listTimeseriesScan: vi.fn().mockResolvedValue({ data: [], warming: false }),
        refetchTimeseries: vi.fn(),
        rebuildTimeseriesCache: vi.fn(),
      };
    });

    const { default: App } = await import("@/App");
    const { configContext } = await import("@/ConfigContext");

    render(
      <configContext.Provider value={makeConfigValue()}>
        <MemoryRouter initialEntries={["/movers"]}>
          <App />
        </MemoryRouter>
      </configContext.Provider>,
    );

    // findAllByText: both the nav item and TopMovers h1 may render "Movers"
    const moversMatches = await screen.findAllByText("Movers");
    expect(moversMatches.length).toBeGreaterThan(0);
    expect(screen.getByTestId("active-route-marker")).toHaveAttribute("data-mode", "movers");
  });

  it("renders support page with navigation", async () => {
    window.history.pushState({}, "", "/support");

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([]),
        getGroups: vi.fn().mockResolvedValue([]),
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getPortfolio: vi.fn(),
        refreshPrices: vi.fn(),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTimeseries: vi.fn().mockResolvedValue([]),
        saveTimeseries: vi.fn(),
        listTimeseries: vi.fn().mockResolvedValue([]),
        listTimeseriesScan: vi.fn().mockResolvedValue({ data: [], warming: false }),
        refetchTimeseries: vi.fn(),
        rebuildTimeseriesCache: vi.fn(),
        getConfig: vi.fn().mockResolvedValue({}),
        updateConfig: vi.fn(),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
      };
    });

    const { default: App } = await import("@/App");

    render(
      <MemoryRouter initialEntries={["/support"]}>
        <App />
      </MemoryRouter>,
    );

    // The app menu, plus the page's own view tabs (#11625).
    expect(await screen.findAllByRole("navigation")).not.toHaveLength(0);
    expect(
      await screen.findByRole("heading", { name: /Configuration/i })
    ).toBeInTheDocument();
  });

  it("adjusts layout for different viewports", async () => {
    window.history.pushState({}, "", "/support");

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([]),
        getGroups: vi.fn().mockResolvedValue([]),
        getGroupInstruments: vi.fn().mockResolvedValue([]),
        getPortfolio: vi.fn(),
        refreshPrices: vi.fn(),
        getAlerts: vi.fn().mockResolvedValue([]),
        getNudges: vi.fn().mockResolvedValue([]),
        getCompliance: vi
          .fn()
          .mockResolvedValue({ owner: "", warnings: [], trade_counts: {} }),
        getTimeseries: vi.fn().mockResolvedValue([]),
        saveTimeseries: vi.fn(),
        listTimeseries: vi.fn().mockResolvedValue([]),
        listTimeseriesScan: vi.fn().mockResolvedValue({ data: [], warming: false }),
        refetchTimeseries: vi.fn(),
        rebuildTimeseriesCache: vi.fn(),
        getConfig: vi.fn().mockResolvedValue({}),
        updateConfig: vi.fn(),
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        getAlertSettings: vi.fn().mockResolvedValue({ threshold: 0 }),
      };
    });

    const { default: App } = await import("@/App");

    window.innerWidth = 375;
    window.dispatchEvent(new Event("resize"));
    const { container, rerender } = render(
      <MemoryRouter initialEntries={["/support"]}>
        <App />
      </MemoryRouter>,
    );
    expect(container.querySelector(".container")).toBeTruthy();

    window.innerWidth = 1024;
    window.dispatchEvent(new Event("resize"));
    rerender(
      <MemoryRouter initialEntries={["/support"]}>
        <App />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole("heading", { name: /Configuration/i })
    ).toBeInTheDocument();
  });

  it("defaults to Group view and orders tabs correctly", async () => {
    window.history.pushState({}, "", "/");
    mockTradingSignals.mockResolvedValue([]);
    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([]),
        getGroups: vi.fn().mockResolvedValue([]),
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
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
        getGroupMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
        getTradingSignals: mockTradingSignals,
        listTimeseries: vi.fn().mockResolvedValue([]),
        listTimeseriesScan: vi.fn().mockResolvedValue({ data: [], warming: false }),
        refetchTimeseries: vi.fn(),
        rebuildTimeseriesCache: vi.fn(),
        getGroupAlphaVsBenchmark: vi
          .fn()
          .mockResolvedValue({ alpha_vs_benchmark: 0 }),
        getGroupTrackingError: vi.fn().mockResolvedValue({ tracking_error: 0 }),
        getGroupMaxDrawdown: vi.fn().mockResolvedValue({ max_drawdown: 0 }),
        getGroupSectorContributions: vi.fn().mockResolvedValue([]),
        getGroupRegionContributions: vi.fn().mockResolvedValue([]),
        getCachedGroupInstruments: undefined,
      };
    });

    const { default: App } = await import("@/App");

    render(
      <MemoryRouter initialEntries={["/"]}>
        <App />
      </MemoryRouter>,
    );

    const groupLink = await screen.findByText("Overview");
    // The link always carries an explicit `group=all` query param (even for
    // the default group) so it never collides with the Family MVP bare-root
    // redirect, which treats '/' with no query as "go to the entry page" (#5075).
    expect(groupLink).toHaveAttribute("href", "/?group=all");
    expect(groupLink).toBeInTheDocument();

    const nav = screen.getByRole("navigation");
    expect(within(nav).getByText("Markets")).toBeInTheDocument();
    // The owner-scoped portfolio is reachable via the dashboard's owner tabs
    // (it renders the same merged view), so the duplicate nav entry is gone.
    expect(within(nav).queryByText("Portfolio")).not.toBeInTheDocument();
    // The operations console ("Configuration", formerly "Support") no longer surfaces in the
    // end-user nav — it moved to the operations menu category, reachable
    // only once already on a support-section page. A real Help entry takes
    // its old spot instead (#7226).
    expect(within(nav).queryByText("Configuration")).not.toBeInTheDocument();
    expect(within(nav).getByText("Help")).toBeInTheDocument();
  });

  it("opens the research search bar and closes after navigating to a result", async () => {
    window.history.pushState({}, "", "/");

    const user = userEvent.setup();

    const searchInstruments = vi
      .fn()
      .mockResolvedValue([{ ticker: "AAA", name: "Alpha Corp" }]);

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([]),
        getGroups: vi.fn().mockResolvedValue([]),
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
        getTopMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
        getGroupMovers: vi.fn().mockResolvedValue({ gainers: [], losers: [] }),
        getTradingSignals: vi.fn().mockResolvedValue([]),
        listTimeseries: vi.fn().mockResolvedValue([]),
        listTimeseriesScan: vi.fn().mockResolvedValue({ data: [], warming: false }),
        refetchTimeseries: vi.fn(),
        rebuildTimeseriesCache: vi.fn(),
        searchInstruments,
      };
    });

    const { default: App } = await import("@/App");

    render(
      <MemoryRouter initialEntries={["/"]}>
        <App />
      </MemoryRouter>,
    );

    // Use a case-insensitive regex to find the research button robustly,
    // avoiding dependency on i18n key resolution order in CI. The toggle is
    // labelled "Show instrument search" (#7223) to distinguish it from the
    // search inputs it reveals.
    const researchButton = screen.getByRole("button", {
      name: /instrument search/i,
    });
    expect(researchButton).toHaveAttribute("aria-expanded", "false");

    await user.click(researchButton);

    const searchInput = await screen.findByLabelText(/Search instruments/i);
    await user.type(searchInput, "AA");

    await new Promise((resolve) => setTimeout(resolve, 350));

    await waitFor(() => expect(searchInstruments).toHaveBeenCalledTimes(1));
    expect(searchInstruments).toHaveBeenCalledWith(
      "AA",
      undefined,
      undefined,
      expect.anything(),
    );

    const result = await screen.findByText("AAA — Alpha Corp");
    await user.click(result);

    await waitFor(() => {
      expect(researchButton).toHaveAttribute("aria-expanded", "false");
    });

    await waitFor(() => {
      expect(screen.queryByLabelText(/Search instruments/i)).not.toBeInTheDocument();
    });
  });

  it("renders the user avatar when logged in", async () => {
    window.history.pushState({}, "", "/");

    vi.doMock("@/api", async () => {
      const actual = await vi.importActual<typeof import("@/api")>("@/api");
      return {
        ...actual,
        getOwners: vi.fn().mockResolvedValue([]),
        getGroups: vi.fn().mockResolvedValue([]),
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
      };
    });

    const { default: App } = await import("@/App");
    const { AuthContext } = await import("@/AuthContext");

    render(
      <AuthContext.Provider
        value={{ user: { picture: "http://example.com/pic.jpg" }, setUser: vi.fn() }}
      >
        <MemoryRouter initialEntries={["/"]}>
          <App />
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    const avatar = await screen.findByRole("img", { name: /user avatar/i });
    expect(avatar).toHaveAttribute("src", "http://example.com/pic.jpg");
  });
});

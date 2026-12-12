import { cleanup, render, screen, waitFor, act, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { GroupPortfolioView } from "@/components/GroupPortfolioView";
import i18n from "@/i18n";
import { configContext, type AppConfig } from "@/ConfigContext";
import { useState } from "react";
import * as api from "@/api";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { WorkspaceTabsContext } from "@/contexts/workspaceTabs";
import type { OwnerSummary } from "@/types";
import { buildPortfolioCsv } from "@/lib/portfolioExport";
import { saveMenuView } from "@/lib/menuView";
// The card loads its own data and has its own tests; here only its place matters.
vi.mock("@/components/DashboardPlanStatus", () => ({
  default: () => <div data-testid="plan-status" />,
}));
vi.mock("@/components/TopMoversSummary", () => ({
  TopMoversSummary: () => <div data-testid="top-movers-summary" />,
}));
vi.mock("@/components/InstrumentDetail", () => ({
  InstrumentDetail: ({ ticker, onClose }: { ticker: string; onClose: () => void }) => (
    <aside>
      <span>Details for {ticker}</span>
      <button type="button" onClick={onClose}>Close instrument details</button>
    </aside>
  ),
}));

const RECHARTS_DIMENSION_WARNING_PATTERN = /width\((?:0|-1)\)|height\((?:0|-1)\)/;

let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
let consoleWarnSpy: ReturnType<typeof vi.spyOn>;

const getRechartsDimensionWarningCalls = (calls: unknown[][]) =>
  calls.filter((args) =>
    args.some(
      (arg) =>
        typeof arg === "string" && RECHARTS_DIMENSION_WARNING_PATTERN.test(arg),
    ),
  );

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  api.clearGroupInstrumentCache();
  // Shared in-flight group metric requests (#7629) must not outlive a test:
  // a stub that falls through to the real network leaves one pending.
  api.clearGroupPerformanceInFlight();
  vi
    .spyOn(api, "getCachedGroupInstruments")
    .mockImplementation((slug, filters) => api.getGroupInstruments(slug, filters));
  consoleErrorSpy = vi.spyOn(console, "error");
  consoleWarnSpy = vi.spyOn(console, "warn");
});

afterEach(async () => {
  // Unmount while the fetch stub is still installed. The global cleanup in
  // setupTests runs after this hook, so without this a late effect (e.g. the
  // one-year TWR fetch) hits the real network once unstubAllGlobals has run
  // and its rejection lands in the next test's console.warn spy.
  cleanup();
  expect(getRechartsDimensionWarningCalls(consoleErrorSpy.mock.calls)).toEqual(
    [],
  );
  expect(getRechartsDimensionWarningCalls(consoleWarnSpy.mock.calls)).toEqual(
    [],
  );
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  api.clearGroupInstrumentCache();
  await act(async () => {
    await i18n.changeLanguage("en");
  });
});

const defaultConfig: AppConfig = {
  relativeViewEnabled: false,
  theme: "system",
  reportingCurrency: "GBP",
  tabs: {
    group: true,
    market: true,
    owner: true,
    instrument: true,
    performance: true,
    transactions: true,
    trading: true,
    screener: true,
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
    "trade-compliance": true,
  },
};

const TestProvider = ({ children, config = {} }: { children: React.ReactNode; config?: Partial<AppConfig> }) => {
  const [relativeViewEnabled, setRelativeViewEnabled] = useState(
    config.relativeViewEnabled ?? false,
  );
  return (
    <configContext.Provider
      value={{
        ...defaultConfig,
        ...config,
        relativeViewEnabled,
        setRelativeViewEnabled,
        refreshConfig: async () => {},
      }}
    >
      {children}
    </configContext.Provider>
  );
};

const renderWithConfig = (ui: React.ReactElement, config: Partial<AppConfig> = {}) =>
  render(
    <MemoryRouter>
      <TestProvider config={config}>{ui}</TestProvider>
    </MemoryRouter>
  );

const instrumentKey = (owner?: string | null, account?: string | null) =>
  `${owner ?? ""}::${account ?? ""}`;

const ownerFixtures: OwnerSummary[] = [
  { owner: "alice", full_name: "Alice Example", accounts: ["isa", "sipp"] },
  { owner: "bob", full_name: "Bob Example", accounts: ["isa"] },
];

const toUrlString = (input: RequestInfo | URL) => {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  if (typeof input === "object" && input && "url" in input) {
    return (input as Request).url;
  }
  return String(input);
};

const mockAllFetches = (
  portfolio: any,
  options: {
    metrics?: { alpha?: any; trackingError?: any; maxDrawdown?: any };
    instruments?: Record<string, any[]>;
    complianceWarnings?: any[];
    complianceFails?: boolean;
    sectorContributions?: any[];
    regionContributions?: any[];
    liveQuotes?: Record<string, any>;
    // Keyed by owner, or by "owner:days" for one window only.
    totalReturns?: Record<string, { total_return_gbp: number | null; total_return_pct: number | null }>;
    // Per-account figures (#11663), keyed by "owner:days".
    accountReturns?: Record<string, any[]>;
    // Group one-year TWR (#7826); unset falls through to the portfolio payload.
    twr?: { time_weighted_return: number | null; partial?: boolean };
  } = {},
) => {
  const {
    metrics,
    instruments = {},
    complianceWarnings = [],
    complianceFails = false,
    sectorContributions = [],
    regionContributions = [],
    liveQuotes = {},
    totalReturns = {},
    accountReturns = {},
    twr,
  } = options;
  const { alpha = 0, trackingError = 0, maxDrawdown = 0 } = metrics ?? {};
  const defaultInstrumentRows =
    instruments[instrumentKey(undefined, undefined)] ?? [];
  const normalizedPortfolio = {
    slug: portfolio.slug ?? "all",
    name: portfolio.name ?? "At a glance",
    as_of: portfolio.as_of ?? "2024-01-01T00:00:00Z",
    members: portfolio.members ?? [],
    total_value_estimate_gbp:
      portfolio.total_value_estimate_gbp ??
      (Array.isArray(portfolio.accounts)
        ? portfolio.accounts.reduce(
            (sum: number, account: any) => sum + Number(account.value_estimate_gbp ?? 0),
            0,
          )
        : 0),
    trades_this_month: portfolio.trades_this_month ?? 0,
    trades_remaining: portfolio.trades_remaining ?? 0,
    accounts: (portfolio.accounts ?? []).map((account: any, _accountIndex: number) => ({
      currency: account.currency ?? "GBP",
      ...account,
      holdings: (account.holdings ?? []).map((holding: any, holdingIndex: number) => ({
        ticker: holding.ticker ?? `${account.owner ?? "owner"}-${account.account_type ?? "acct"}-${holdingIndex}`,
        name: holding.name ?? `Holding ${holdingIndex + 1}`,
        ...holding,
      })),
    })),
  };

  const toUrlString = (input: RequestInfo | URL) => {
    if (typeof input === "string") return input;
    if (input instanceof URL) return input.toString();
    if (typeof input === "object" && input && "url" in input) {
      return (input as Request).url;
    }
    return String(input);
  };

  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = toUrlString(input);
    if (url.includes("/portfolio-group/") && url.includes("/instruments")) {
      const parsed = new URL(url);
      const owner = parsed.searchParams.get("owner");
      const account = parsed.searchParams.get("account_type");
      const key = instrumentKey(owner, account);
      const rows = instruments[key] ?? defaultInstrumentRows;
      return Promise.resolve({
        ok: true,
        json: async () => rows,
      } as Response);
    }
    if (url.includes("/compliance/")) {
      if (complianceFails) return Promise.reject(new Error("compliance unavailable"));
      return Promise.resolve({ ok: true, json: async () => ({ warnings: complianceWarnings }) } as Response);
    }
    if (url.endsWith("/accounts")) {
      return Promise.resolve({ ok: true, json: async () => ({ status: "created", owner: "alice", account: "isa", currency: "GBP" }) } as Response);
    }
    if (url.endsWith("/holdings/manual")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          status: "preview",
          owner: "alice",
          account: "isa",
          holding: { ticker: "VWRL", units: 1 },
          transaction: { type: "TRANSFER_IN", ticker: "VWRL", units: 1, price_gbp: 100, date: "2026-10-07" },
          units_before: 0,
        }),
      } as Response);
    }
    if (url.includes("/instrument/admin/groups")) {
      return Promise.resolve({
        ok: true,
        json: async () => sectorContributions,
      } as Response);
    }
    if (url.includes("/portfolio/") && url.includes("/sectors")) {
      return Promise.resolve({
        ok: true,
        json: async () => sectorContributions,
      } as Response);
    }
    if (url.includes("/instrument/admin/groupings")) {
      return Promise.resolve({
        ok: true,
        json: async () => regionContributions,
      } as Response);
    }
    if (url.includes("/portfolio-group/") && url.includes("/movers")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({ gainers: [], losers: [] }),
      } as Response);
    }
    if (url.includes("/trading-agent/signals")) {
      return Promise.resolve({
        ok: true,
        json: async () => [
          { ticker: "AAA", name: "AAA", action: "buy", reason: "" },
        ],
      } as Response);
    }
    if (url.includes("/total-return/accounts")) {
      const parsed = new URL(url);
      const owner = decodeURIComponent(parsed.pathname.split("/").slice(-3)[0]);
      const days = Number(parsed.searchParams.get("days"));
      const accounts = accountReturns[`${owner}:${days}`];
      if (!accounts) return Promise.reject(new Error(`no account returns for ${owner}`));
      return Promise.resolve({ ok: true, json: async () => ({ owner, days, accounts }) } as Response);
    }
    if (url.includes("/total-return")) {
      const parsed = new URL(url);
      const owner = decodeURIComponent(parsed.pathname.split("/").slice(-2)[0]);
      const days = Number(parsed.searchParams.get("days"));
      const figures = totalReturns[`${owner}:${days}`] ?? totalReturns[owner];
      if (!figures) return Promise.reject(new Error(`no total return for ${owner}`));
      return Promise.resolve({
        ok: true,
        json: async () => ({ owner, days, ...figures }),
      } as Response);
    }
    if (twr && url.includes("/performance-group/") && url.includes("/twr")) {
      return Promise.resolve({ ok: true, json: async () => ({ group: "all", ...twr }) } as Response);
    }
    if (url.includes("/alpha")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({ alpha_vs_benchmark: alpha }),
      } as Response);
    }
    if (url.includes("tracking-error")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({ tracking_error: trackingError }),
      } as Response);
    }
    if (url.includes("max-drawdown")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({ max_drawdown: maxDrawdown }),
      } as Response);
    }
    if (url.includes("/portfolio-group/") && url.includes("/sectors")) {
      return Promise.resolve({
        ok: true,
        json: async () => sectorContributions,
      } as Response);
    }
    if (url.includes("/prices/live/quotes")) {
      return Promise.resolve({ ok: true, json: async () => ({ quotes: liveQuotes }) } as Response);
    }
    if (url.includes("/portfolio-group/") && url.includes("/regions")) {
      return Promise.resolve({
        ok: true,
        json: async () => regionContributions,
      } as Response);
    }
    return Promise.resolve({
      ok: true,
      json: async () => normalizedPortfolio,
    } as Response);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

describe("GroupPortfolioView", () => {
  describe("simple and advanced view order (#12190)", () => {
    afterEach(() => {
      saveMenuView("advanced");
      window.localStorage.clear();
    });

    const renderView = async (view: "simple" | "advanced", config: Partial<AppConfig> = {}) => {
      saveMenuView(view);
      mockAllFetches({ name: "At a glance", accounts: [] });
      vi.spyOn(api, "getPensionSettings").mockResolvedValue({});
      renderWithConfig(
        <GroupPortfolioView
          slug="all"
          owners={ownerFixtures}
          notices={<div data-testid="notices" />}
        />,
        config,
      );
      await screen.findByRole("heading", { level: 1, name: /At a glance/ });
      return screen.findByTestId("plan-status");
    };
    const follows = (first: Element, second: Element) =>
      Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

    it("puts plan status above everything else in the simple view", async () => {
      const planStatus = await renderView("simple", {
        tabs: { ...defaultConfig.tabs, help: true },
      });

      const banner = await screen.findByRole("region", { name: "New to AllotMint?" });
      const heading = screen.getByRole("heading", { level: 1 });
      for (const later of [screen.getByTestId("notices"), banner, heading]) {
        expect(follows(planStatus, later)).toBe(true);
      }
      expect(screen.queryByLabelText("Change pricing date")).not.toBeInTheDocument();
      expect(screen.queryByRole("checkbox", { name: "Workspace tabs" })).not.toBeInTheDocument();
      expect(screen.queryByRole("checkbox", { name: "Relative view" })).not.toBeInTheDocument();
    });

    it("keeps a way out of the relative view in the simple view", async () => {
      saveMenuView("simple");
      mockAllFetches({ name: "At a glance", accounts: [] });
      renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />, {
        relativeViewEnabled: true,
      });

      expect(await screen.findByRole("checkbox", { name: "Relative view" })).toBeChecked();
    });

    it("keeps the advanced view's order and controls", async () => {
      const planStatus = await renderView("advanced");

      const heading = screen.getByRole("heading", { level: 1 });
      expect(follows(screen.getByTestId("notices"), heading)).toBe(true);
      expect(follows(heading, planStatus)).toBe(true);
      expect(screen.getByLabelText("Change pricing date")).toBeInTheDocument();
      expect(screen.getByRole("checkbox", { name: "Relative view" })).toBeInTheDocument();
    });
  });

  describe("account links in the owner table (#11661)", () => {
    const accounts = [
      { owner: "alice", account_type: "isa", display_name: "Rainy day", value_estimate_gbp: 100, holdings: [] },
      { owner: "alice", account_type: "isa-2", display_name: "Main ISA", value_estimate_gbp: 200, holdings: [] },
    ];

    const expandAlice = async (config: Partial<AppConfig> = {}) => {
      mockAllFetches({ name: "At a glance", accounts });
      renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />, config);
      const table = await waitFor(() => {
        const found = screen.getAllByRole("table").find((entry) => within(entry).queryByText("Alice Example"));
        expect(found).toBeTruthy();
        return found!;
      });
      await userEvent.click(within(table).getByText("Alice Example"));
      return table;
    };

    it("links each account to the accounts page by its own id", async () => {
      const table = await expandAlice();

      expect(within(table).getByRole("link", { name: "Rainy day (GBP)" })).toHaveAttribute(
        "href",
        "/accounts?owner=alice&account=isa",
      );
      expect(within(table).getByRole("link", { name: "Main ISA (GBP)" })).toHaveAttribute(
        "href",
        "/accounts?owner=alice&account=isa-2",
      );

      await userEvent.click(within(table).getByText("Alice Example"));
      expect(within(table).queryByRole("link", { name: "Main ISA (GBP)" })).not.toBeInTheDocument();
    });

    it("shows plain names when the accounts tab is disabled", async () => {
      const table = await expandAlice({ disabledTabs: ["accounts"] });

      expect(within(table).getByText("Main ISA (GBP)")).toBeInTheDocument();
      expect(within(table).queryByRole("link", { name: "Main ISA (GBP)" })).not.toBeInTheDocument();
    });
  });

  it("links gain contribution to the matching allocation dimension", async () => {
    mockAllFetches(
      { name: "At a glance", accounts: [] },
      {
        sectorContributions: [{ sector: "Technology", gain_gbp: 25 }],
        regionContributions: [{ region: "UK", gain_gbp: 10 }],
      },
    );
    const user = userEvent.setup();

    renderWithConfig(<GroupPortfolioView slug="family" owners={ownerFixtures} />);

    expect(await screen.findByText("Contribution shows which parts of the portfolio drove gains and losses.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View allocation by industries" })).toHaveAttribute(
      "href",
      "/allocation?group=family&view=sector",
    );

    await user.click(screen.getByRole("button", { name: "Region" }));
    expect(screen.getByRole("link", { name: "View allocation by regions" })).toHaveAttribute(
      "href",
      "/allocation?group=family&view=region",
    );
  });

  describe("stored-price basis for totals (#12074)", () => {
    // 10 units stored at £10. Pension Forecast and Strategy value the same
    // stored prices, so the total must be £100 whatever the market says now.
    const accounts = [
      {
        owner: "alice",
        account_type: "isa",
        value_estimate_gbp: 100,
        holdings: [
          { ticker: "AAA.L", units: 10, market_value_gbp: 100, last_price_date: "2023-12-29" },
        ],
      },
    ];
    // £9 against a previous close of £10: down £1 a unit today, 10%.
    const quotes = {
      "AAA.L": {
        price: 9,
        price_gbp: 9,
        currency: "GBP",
        previous_close: 10,
        change_pct: -10,
        timestamp: "2024-01-01T12:00:00Z",
        is_stale: false,
        market_state: "REGULAR",
      },
    };

    it("values the total at stored prices and shows the live move as today's change", async () => {
      mockAllFetches({ accounts }, { liveQuotes: quotes });
      renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

      await waitFor(() =>
        expect(screen.getByTestId("portfolio-sentence")).toHaveTextContent(
          "worth £100.00 — down £10.00 (10.00%) today",
        ),
      );
      expect(screen.queryByText("£90.00")).not.toBeInTheDocument();
    });

    it("dates the stored prices once and labels when today's quotes are from", async () => {
      mockAllFetches({ accounts, as_of: "2023-12-29T00:00:00Z" }, { liveQuotes: quotes });
      renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

      const quoteTime = new Date("2024-01-01T12:00:00Z").toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
      await waitFor(() =>
        expect(screen.getByTestId("price-timestamps").textContent).toBe(
          `Today's change uses live quotes from ${quoteTime}; totals don't include it.`,
        ),
      );
      expect(screen.getAllByText(/Pricing as of|stored closing prices/)).toHaveLength(1);
    });

    it("says the totals include overdrawn cash that Strategy leaves out (#11963)", async () => {
      mockAllFetches({
        accounts: [
          {
            ...accounts[0],
            value_estimate_gbp: 60,
            holdings: [
              ...accounts[0].holdings,
              { ticker: "CASH.GBP", instrument_type: "Cash", units: -40, market_value_gbp: -40 },
            ],
          },
        ],
      });
      renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

      const note = await screen.findByTestId("negative-value-note");
      expect(note).toHaveTextContent("-£40.00");
    });
  });

  it("shows per-owner totals with percentages in relative view", async () => {
    const mockPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            {
              units: 1,
              cost_basis_gbp: 80,
              market_value_gbp: 100,
              day_change_gbp: 5,
            },
          ],
        },
        {
          owner: "bob",
          account_type: "isa",
          value_estimate_gbp: 200,
          holdings: [
            {
              units: 1,
              cost_basis_gbp: 150,
              market_value_gbp: 200,
              day_change_gbp: -10,
            },
          ],
        },
      ],
    };

    mockAllFetches(mockPortfolio);

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await waitFor(() =>
      expect(screen.getAllByText("Alice Example").length).toBeGreaterThan(0),
    );

    const toggle = screen.getAllByLabelText('Relative view')[0];
    await userEvent.click(toggle);

    const ownerTable = screen
      .getAllByRole("table")
      .find((table) => within(table).queryByText("Account holder"));
    expect(ownerTable).toBeTruthy();
    expect(within(ownerTable!).getByText("Alice Example")).toBeInTheDocument();
    expect(within(ownerTable!).getByText("Bob Example")).toBeInTheDocument();
    expect(within(ownerTable!).getAllByText("66.67%").length).toBeGreaterThan(0);
    expect(within(ownerTable!).getByText("5.26%")).toBeInTheDocument();
    expect(within(ownerTable!).getByText("-4.76%")).toBeInTheDocument();
    // Gain since purchase (alice: 25%) is no longer a column.
    expect(within(ownerTable!).queryByText("25.00%")).toBeNull();
    expect(screen.queryByText("Total Value")).toBeNull();
  });

  it("lines index rows up with the owner table's columns in both views (#10877)", async () => {
    window.localStorage.clear();
    mockAllFetches({
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [{ units: 1, cost_basis_gbp: 80, market_value_gbp: 100, day_change_gbp: 5 }],
        },
      ],
    });
    vi.spyOn(api, "getIndexSummary").mockResolvedValue({
      indexes: [
        {
          name: "FTSE 100",
          symbol: "^FTSE",
          currency: "GBP",
          value: 8000,
          value_gbp: 8000,
          as_of: null,
          changes: { "1D": null, "1W": null, "1M": null, "1Y": null, "3Y": null },
          total_return_1y: null,
          total_return_3y: null,
        },
      ],
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);
    await userEvent.click(await screen.findByLabelText("Show market indices"));

    const expectAligned = async () => {
      const indexRow = await screen.findByTestId("index-row-^FTSE");
      const table = indexRow.closest("table")!;
      const headerCount = within(table).getAllByRole("columnheader").length;
      const ownerRow = within(table).getByText("Alice Example").closest("tr")!;
      expect(within(ownerRow).getAllByRole("cell")).toHaveLength(headerCount);
      expect(within(indexRow).getAllByRole("cell")).toHaveLength(headerCount);
      const groupRow = within(table).getByText("Indices").closest("tr")!;
      expect(within(groupRow).getAllByRole("cell")).toHaveLength(headerCount);
    };

    await expectAligned();
    await userEvent.click(screen.getAllByLabelText("Relative view")[0]);
    await expectAligned();
    window.localStorage.clear();
  });

  it("shows 1W/1M/1Y/3Y changes over holdings with known history (#10746)", async () => {
    const mockPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 200,
          holdings: [
            {
              units: 1,
              cost_basis_gbp: 80,
              market_value_gbp: 100,
              day_change_gbp: 1,
              change_1w_gbp: 10,
              change_1m_gbp: -20,
              change_1y_gbp: null,
              change_3y_gbp: 40,
            },
            {
              // No history for any window: left out of the totals and the % base.
              units: 1,
              cost_basis_gbp: 50,
              market_value_gbp: 50,
              day_change_gbp: 0,
              change_1w_gbp: null,
              change_1m_gbp: null,
              change_1y_gbp: null,
              change_3y_gbp: null,
            },
            {
              // Cash: a known 0 change, so its value is in the % base.
              ticker: "CASH.GBP",
              instrument_type: "cash",
              units: 50,
              market_value_gbp: 50,
              day_change_gbp: 0,
              change_1w_gbp: 0,
              change_1m_gbp: 0,
              change_1y_gbp: 0,
              change_3y_gbp: 0,
            },
          ],
        },
      ],
    };

    mockAllFetches(mockPortfolio);

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await waitFor(() =>
      expect(screen.getAllByText("Alice Example").length).toBeGreaterThan(0),
    );

    const ownerTable = screen
      .getAllByRole("table")
      .find((table) => within(table).queryByText("Account holder"));
    expect(ownerTable).toBeTruthy();
    expect(within(ownerTable!).getByText("1W Price Change")).toBeInTheDocument();
    expect(within(ownerTable!).getByText("3Y Price Change")).toBeInTheDocument();
    expect(within(ownerTable!).queryByText("Gain Since Purchase")).toBeNull();

    const ownerRow = within(ownerTable!)
      .getAllByRole("row")
      .find((row) => within(row).queryByText("Alice Example"));
    const cells = within(ownerRow!)
      .getAllByRole("cell")
      .map((cell) => cell.textContent?.trim());
    // Base = £100 holding + £50 cash: 10 on a start value of 140; -20 on 170.
    // 1Y: only the cash has a known change, so £0 (0%). 3Y: 40 on 110.
    expect(cells[6]).toBe("£10.00 (7.14%)");
    expect(cells[7]).toBe("-£20.00 (-11.76%)");
    expect(cells[8]).toBe("£0.00 (0.00%)");
    expect(cells[9]).toBe("£40.00 (36.36%)");

    await userEvent.click(screen.getAllByLabelText("Relative view")[0]);
    const relativeRow = within(ownerTable!)
      .getAllByRole("row")
      .find((row) => within(row).queryByText("Alice Example"));
    // Relative view hides the £ Day Change column and the £ amounts.
    const relativeCells = within(relativeRow!)
      .getAllByRole("cell")
      .map((cell) => cell.textContent?.trim());
    expect(relativeCells.slice(5, 9)).toEqual(["7.14%", "-11.76%", "0.00%", "36.36%"]);
  });

  it("reserves the total-return cells with skeleton pills while they load (#11704)", async () => {
    mockAllFetches({
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 1000,
          holdings: [{ units: 1, cost_basis_gbp: 900, market_value_gbp: 1000 }],
        },
      ],
    });
    const base = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input: any, init?: any) =>
      String(input).includes("/total-return")
        ? new Promise<Response>(() => {})
        : base(input, init),
    );

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    const ownerTable = await waitFor(() => {
      const table = screen
        .getAllByRole("table")
        .find((candidate) => within(candidate).queryByText("Account holder"));
      expect(table).toBeTruthy();
      return table!;
    });
    await waitFor(() =>
      expect(ownerTable.querySelectorAll("td .animate-pulse").length).toBeGreaterThan(0),
    );
    expect(within(ownerTable).queryByText("…")).not.toBeInTheDocument();
    expect(within(ownerTable).getAllByText("Loading…").length).toBeGreaterThan(0);
  });

  it("shows the 1Y and 3Y total return per owner, including income (#10763)", async () => {
    const holding = (owner: string) => ({
      owner,
      account_type: "isa",
      value_estimate_gbp: 1000,
      holdings: [{ units: 1, cost_basis_gbp: 900, market_value_gbp: 1000, change_1y_gbp: 20 }],
    });
    mockAllFetches(
      { name: "At a glance", accounts: [holding("alice"), holding("bob")] },
      {
        totalReturns: {
          "alice:365": { total_return_gbp: 55.5, total_return_pct: 0.0567 },
          "alice:1095": { total_return_gbp: 210, total_return_pct: 0.2345 },
        },
      },
    );

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    const ownerTable = await waitFor(() => {
      const table = screen
        .getAllByRole("table")
        .find((candidate) => within(candidate).queryByText("Account holder"));
      expect(table).toBeTruthy();
      return table!;
    });
    // Definitions are real, focusable info buttons - not hover-only title
    // attributes (#11702).
    expect(within(ownerTable).getByText("1Y Total Return")).not.toHaveAttribute("title");
    const infoButtons = within(ownerTable).getAllByRole("button", {
      name: "What does the total return column mean?",
    });
    expect(infoButtons.length).toBeGreaterThanOrEqual(4);
    const threeYearTip = within(
      within(ownerTable).getByText("3Y Total Return").closest("th")!,
    ).getByRole("tooltip");
    expect(threeYearTip).toHaveTextContent("not annualised");
    expect(threeYearTip).toHaveTextContent("Time-Weighted Return");
    expect(threeYearTip).toHaveTextContent("XIRR");
    const user = userEvent.setup();
    await user.click(
      within(within(ownerTable).getByText("3Y Total Return").closest("th")!).getByRole("button"),
    );
    expect(
      within(within(ownerTable).getByText("3Y Total Return").closest("th")!).getByRole("button"),
    ).toHaveAttribute("aria-expanded", "true");
    const priceTip = within(
      within(ownerTable).getByText("3Y Price Change").closest("th")!,
    ).getByRole("tooltip");
    expect(priceTip).toHaveTextContent("Not a time-weighted return");
    expect(within(ownerTable).getByText("3Y Price Change")).not.toHaveAttribute("title");
    const cellsFor = (name: string) =>
      within(
        within(ownerTable)
          .getAllByRole("row")
          .find((row) => within(row).queryByText(name))!,
      )
        .getAllByRole("cell")
        .map((cell) => cell.textContent?.trim());

    // 1Y then 3Y total return (£, %) follow the price-only 3Y Price Change in column 9.
    await waitFor(() =>
      expect(cellsFor("Alice Example").slice(8, 14)).toEqual([
        "£20.00 (2.04%)",
        "—",
        "£55.50",
        "5.67%",
        "£210.00",
        "23.45%",
      ]),
    );
    // Bob's requests failed: shown as unavailable, never as a zero return.
    expect(cellsFor("Bob Example").slice(10, 14)).toEqual(["—", "—", "—", "—"]);
    expect(consoleWarnSpy).toHaveBeenCalledWith("1Y total return unavailable for bob", expect.any(Error));
    expect(consoleWarnSpy).toHaveBeenCalledWith("3Y total return unavailable for bob", expect.any(Error));
  });

  it("shows each account's total return once the owner is expanded (#11663)", async () => {
    const account = (accountType: string, value: number, displayName?: string) => ({
      owner: "alice",
      account_type: accountType,
      // Figures match on account_type, whatever the row is labelled.
      display_name: displayName,
      value_estimate_gbp: value,
      holdings: [{ units: 1, market_value_gbp: value }],
    });
    const fetchMock = mockAllFetches(
      { name: "At a glance", accounts: [account("ISA-2", 10010, "Rainy day saver"), account("sipp", 500)] },
      {
        accountReturns: {
          "alice:365": [{ account_type: "isa-2", total_return_gbp: 10, total_return_pct: 0.001 }],
          "alice:1095": [{ account_type: "isa-2", total_return_gbp: 12, total_return_pct: 0.0012 }],
        },
      },
    );
    const requestedAccounts = () =>
      fetchMock.mock.calls.filter(([input]) => String(input).includes("/total-return/accounts"));

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);
    const ownerRow = (await screen.findByRole("cell", { name: /Alice Example/ })).closest("tr")!;
    expect(requestedAccounts()).toHaveLength(0);

    await userEvent.click(ownerRow);

    const cellsFor = (name: RegExp) =>
      within(screen.getByRole("cell", { name }).closest("tr")!)
        .getAllByRole("cell")
        .map((cell) => cell.textContent?.trim());
    await waitFor(() =>
      expect(cellsFor(/^Rainy day saver/).slice(-4)).toEqual(["£10.00", "0.10%", "£12.00", "0.12%"]),
    );
    // No ledger for the SIPP: a dash, never a zero return.
    expect(cellsFor(/^SIPP/).slice(-4)).toEqual(["—", "—", "—", "—"]);
    expect(requestedAccounts()).toHaveLength(2);
  });

  it("renders the pricing as-of date", async () => {
    const mockPortfolio = {
      name: "At a glance",
      as_of: "2024-04-01T12:00:00Z",
      accounts: [],
    };

    mockAllFetches(mockPortfolio);

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await waitFor(() => {
      expect(
        screen.getByText("Pricing as of 2024-04-01", { exact: false }),
      ).toBeInTheDocument();
    });
  });

  it("reads account freshness without fetching any full ledger (#12204)", async () => {
    mockAllFetches({
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [{ ticker: "AAA", units: 1, market_value_gbp: 100 }],
        },
      ],
    });
    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    const urls = () => vi.mocked(fetch).mock.calls.map(([u]) => String(u));
    await waitFor(() =>
      expect(urls().some((u) => u.includes("/transactions/latest-dates?owner=alice"))).toBe(true),
    );
    expect(urls().filter((u) => /\/transactions\?/.test(u))).toEqual([]);
  });

  describe("portfolio sentence (#7826)", () => {
    const sentencePortfolio = (dayChange: number | undefined) => ({
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 1000,
          holdings: [
            {
              ticker: "AAA",
              units: 1,
              cost_basis_gbp: 900,
              market_value_gbp: 1000,
              day_change_gbp: dayChange,
              instrument_type: "equity",
            },
          ],
        },
      ],
    });

    it("summarises value, day change and the one-year return above the cards", async () => {
      mockAllFetches(sentencePortfolio(-10), { twr: { time_weighted_return: 0.154 } });

      renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

      const sentence = await screen.findByTestId("portfolio-sentence");
      expect(sentence).toHaveTextContent(/^Your portfolio is worth £1,000\.00 — down £10\.00 \(0\.99%\) today/);
      await waitFor(() =>
        expect(sentence).toHaveTextContent("and up 15.4% over the past year."),
      );
      // #12126: the plan status comes first, and the day's move has context.
      const status = await screen.findByTestId("plan-status");
      expect(status.compareDocumentPosition(screen.getByTestId("portfolio-sentence"))).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
      expect(screen.getByTestId("portfolio-day-context")).toHaveTextContent(
        "not on one day's change",
      );
    });

    it("leaves out clauses whose data is missing instead of printing zero", async () => {
      mockAllFetches(sentencePortfolio(undefined), {
        twr: { time_weighted_return: 0.2, partial: true },
      });

      renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

      const sentence = await screen.findByTestId("portfolio-sentence");
      await waitFor(() =>
        expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes("/twr"))).toBe(true),
      );
      expect(sentence).toHaveTextContent(/^Your portfolio is worth £1,000\.00\.$/);
      expect(sentence).not.toHaveTextContent("0.00%");
      expect(screen.queryByTestId("portfolio-day-context")).not.toBeInTheDocument();
    });
  });

  it("suppresses day change percentage when the baseline is nearly zero", async () => {
    const mockPortfolio = {
      name: "Tiny balances",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 0.0095,
          holdings: [
            {
              units: 1,
              cost_basis_gbp: 0.0095,
              market_value_gbp: 0.0095,
              day_change_gbp: 0.009,
              instrument_type: "equity",
            },
          ],
        },
      ],
    };

    mockAllFetches(mockPortfolio);

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await waitFor(() =>
      expect(screen.getAllByText("Alice Example").length).toBeGreaterThan(0),
    );

    const ownerTable = screen
      .getAllByRole("table")
      .find((table) => within(table).queryByText("Account holder"));
    expect(ownerTable).toBeTruthy();

    const ownerRow = within(ownerTable!)
      .getAllByRole("row")
      .find((row) => within(row).queryByText("Alice Example"));
    expect(ownerRow).toBeTruthy();

    const ownerCells = within(ownerRow!)
      .getAllByRole("cell")
      .map((cell) => cell.textContent?.trim());
    expect(ownerCells[5]).toBe("—");

    await userEvent.click(ownerRow!);

    await waitFor(() =>
      expect(
        within(ownerTable!)
          .getAllByRole("row")
          .some((row) => within(row).queryByText(/isa/i)),
      ).toBe(true),
    );

    const accountRow = within(ownerTable!)
      .getAllByRole("row")
      .find((row) => within(row).queryByText(/isa/i));
    expect(accountRow).toBeTruthy();

    const accountCells = within(accountRow!)
      .getAllByRole("cell")
      .map((cell) => cell.textContent?.trim());
    expect(accountCells[5]).toBe("—");
  });

  it("renders instrument type pie chart", async () => {
    const mockPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            {
              units: 1,
              cost_basis_gbp: 80,
              market_value_gbp: 100,
              instrument_type: "equity",
            },
          ],
        },
        {
          owner: "bob",
          account_type: "isa",
          value_estimate_gbp: 200,
          holdings: [
            {
              units: 1,
              cost_basis_gbp: 200,
              market_value_gbp: 200,
              instrument_type: "cash",
            },
          ],
        },
      ],
    };

    mockAllFetches(mockPortfolio);

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await waitFor(() => {
      const containers = document.querySelectorAll(
        ".recharts-responsive-container",
      );
      expect(containers.length).toBeGreaterThan(0);
    });
  });

  it("switches instrument rows across owner and account tabs", async () => {
    const mockPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [],
        },
        {
          owner: "alice",
          account_type: "general",
          value_estimate_gbp: 50,
          holdings: [],
        },
        {
          owner: "bob",
          account_type: "isa",
          value_estimate_gbp: 200,
          holdings: [],
        },
      ],
    };

    const instruments = {
      [instrumentKey()]: [
        {
          ticker: "ALL",
          name: "All Combined",
          units: 1,
          market_value_gbp: 100,
          gain_gbp: 10,
        },
      ],
      [instrumentKey("alice")]: [
        {
          ticker: "AL-ALL",
          name: "Alice Aggregate",
          units: 2,
          market_value_gbp: 150,
          gain_gbp: 15,
        },
      ],
      [instrumentKey("alice", "isa")]: [
        {
          ticker: "AL-ISA",
          name: "Alice ISA",
          units: 3,
          market_value_gbp: 120,
          gain_gbp: 12,
        },
      ],
      [instrumentKey("bob")]: [
        {
          ticker: "BOB",
          name: "Bob Aggregate",
          units: 4,
          market_value_gbp: 180,
          gain_gbp: 18,
        },
      ],
    };

    const fetchMock = mockAllFetches(mockPortfolio, { instruments });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) =>
          toUrlString(input as RequestInfo | URL).endsWith("/instruments"),
        ),
      ).toBe(true),
    );
    expect(screen.queryByRole("tab", { name: "All accounts" })).not.toBeInTheDocument();

    await userEvent.click(
      await screen.findByRole("tab", { name: "Alice Example" }),
    );

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) =>
          toUrlString(input as RequestInfo | URL).includes("owner=alice"),
        ),
      ).toBe(true),
    );
    const allAccountsTab = screen.getByRole("tab", { name: "All accounts" });
    expect(allAccountsTab).toHaveAttribute("aria-selected", "true");
    // Account tabs show the human label, not the raw "isa" slug (#7343).
    expect(screen.getByRole("tab", { name: "ISA" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: "ISA" }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) =>
          toUrlString(input as RequestInfo | URL).includes("owner=alice") &&
          toUrlString(input as RequestInfo | URL).includes("account_type=isa"),
        ),
      ).toBe(true),
    );
    expect(screen.getByRole("tab", { name: "ISA" })).toHaveAttribute("aria-selected", "true");

    await userEvent.click(
      await screen.findByRole("tab", { name: "Bob Example" }),
    );
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) =>
          toUrlString(input as RequestInfo | URL).includes("owner=bob"),
        ),
      ).toBe(true),
    );
  });

  it("renders the weighted fund charge from holdings' ongoing_charge_pct (#7834)", async () => {
    // Shaped as enrich_holding emits it (tests/test_fund_charges_e2e.py):
    // a catalogue charge on one fund, null for the fund with no fee data.
    const mockPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 1500,
          holdings: [
            { ticker: "VWRL.L", units: 10, market_value_gbp: 1000, instrument_type: "etf", ongoing_charge_pct: 0.22 },
            { ticker: "NOFEE.L", units: 5, market_value_gbp: 500, instrument_type: "fund", ongoing_charge_pct: null },
          ],
        },
      ],
    };
    mockAllFetches(mockPortfolio);

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    expect(await screen.findByTestId("fund-charges-weighted")).toHaveTextContent("0.22%");
    expect(screen.getByTestId("fund-charges-weighted")).not.toHaveTextContent("Unknown");
    expect(screen.getByTestId("fund-charges-annual")).toHaveTextContent("2.20");
    expect(screen.getByText(/1 of 2 holdings with no fee data/)).toBeInTheDocument();
  });

  it("shows concentration warning when holdings data exceeds 20%", async () => {
    const mockPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 300,
          holdings: [
            { ticker: "AAA", units: 1, market_value_gbp: 210, instrument_type: "equity" },
            { ticker: "BBB", units: 1, market_value_gbp: 90, instrument_type: "equity" },
          ],
        },
      ],
    };

    mockAllFetches(mockPortfolio, {
      instruments: {
        [instrumentKey()]: [
          { ticker: "AAA", name: "Alpha", market_value_gbp: 60, gain_gbp: 0 },
          { ticker: "BBB", name: "Beta", market_value_gbp: 60, gain_gbp: 0 },
          { ticker: "CCC", name: "Gamma", market_value_gbp: 60, gain_gbp: 0 },
          { ticker: "DDD", name: "Delta", market_value_gbp: 60, gain_gbp: 0 },
          { ticker: "EEE", name: "Epsilon", market_value_gbp: 60, gain_gbp: 0 },
        ],
      },
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    expect(
      await screen.findByText("Top holding AAA is 70.00% of your portfolio"),
    ).toBeInTheDocument();
  });

  it("does not show concentration warning when no holding exceeds 20%", async () => {
    const mockPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 400,
          holdings: [
            { ticker: "AAA", units: 1, market_value_gbp: 80, instrument_type: "equity" },
            { ticker: "BBB", units: 1, market_value_gbp: 80, instrument_type: "equity" },
            { ticker: "CCC", units: 1, market_value_gbp: 80, instrument_type: "equity" },
            { ticker: "DDD", units: 1, market_value_gbp: 80, instrument_type: "equity" },
            { ticker: "EEE", units: 1, market_value_gbp: 80, instrument_type: "equity" },
          ],
        },
      ],
    };

    mockAllFetches(mockPortfolio);

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await screen.findByText("At a glance");
    await waitFor(() =>
      expect(screen.queryByText(/Top holding .* is .* of your portfolio/i)).toBeNull(),
    );
  });

  it("does not show concentration warning when filtered to a single owner", async () => {
    const mockPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 300,
          holdings: [
            { ticker: "AAA", units: 1, market_value_gbp: 210, instrument_type: "equity" },
            { ticker: "BBB", units: 1, market_value_gbp: 90, instrument_type: "equity" },
          ],
        },
        {
          owner: "bob",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            { ticker: "CCC", units: 1, market_value_gbp: 100, instrument_type: "equity" },
          ],
        },
      ],
    };

    mockAllFetches(mockPortfolio, {
      instruments: {
        [instrumentKey("alice")]: [
          { ticker: "AAA", name: "Alpha", market_value_gbp: 210, gain_gbp: 0 },
        ],
      },
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    expect(
      await screen.findByText("Top holding AAA is 52.50% of your portfolio"),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: "Alice Example" }));

    await waitFor(() =>
      expect(screen.queryByText(/Top holding .* is .* of your portfolio/i)).toBeNull(),
    );
  });

  it("falls back to duplication insight when concentration is not triggered", async () => {
    mockAllFetches({
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            { ticker: "VWRL.L", units: 1, market_value_gbp: 20, instrument_type: "etf" },
            { ticker: "AAA", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "BBB", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "CCC", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "DDD", units: 1, market_value_gbp: 20, instrument_type: "equity" },
          ],
        },
        {
          owner: "bob",
          account_type: "sipp",
          value_estimate_gbp: 100,
          holdings: [
            { ticker: "VWRL.L", units: 1, market_value_gbp: 20, instrument_type: "etf" },
            { ticker: "EEE", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "FFF", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "GGG", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "HHH", units: 1, market_value_gbp: 20, instrument_type: "equity" },
          ],
        },
      ],
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    expect(
      await screen.findByText("You hold VWRL.L in 2 accounts"),
    ).toBeInTheDocument();
  });

  it("counts duplicated tickers across distinct same-owner account rows", async () => {
    mockAllFetches({
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            { ticker: "VWRL.L", units: 1, market_value_gbp: 20, instrument_type: "etf" },
            { ticker: "AAA", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "BBB", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "CCC", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "DDD", units: 1, market_value_gbp: 20, instrument_type: "equity" },
          ],
        },
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            { ticker: "VWRL.L", units: 1, market_value_gbp: 20, instrument_type: "etf" },
            { ticker: "EEE", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "FFF", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "GGG", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "HHH", units: 1, market_value_gbp: 20, instrument_type: "equity" },
          ],
        },
      ],
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    expect(
      await screen.findByText("You hold VWRL.L in 2 accounts"),
    ).toBeInTheDocument();
  });

  it("breaks duplication ties by duplicated market value", async () => {
    // AAA and BBB both appear in 2 accounts (tied on count). BBB has higher total
    // market value (35 vs 10) so it wins. No single ticker exceeds the 20%
    // concentration threshold (BBB = 35/200 = 17.5%), so duplication fires first.
    mockAllFetches({
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            { ticker: "AAA", units: 1, market_value_gbp: 5, instrument_type: "equity" },
            { ticker: "BBB", units: 1, market_value_gbp: 15, instrument_type: "equity" },
            { ticker: "CCC", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "DDD", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "EEE", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "FFF", units: 1, market_value_gbp: 20, instrument_type: "equity" },
          ],
        },
        {
          owner: "bob",
          account_type: "sipp",
          value_estimate_gbp: 100,
          holdings: [
            { ticker: "AAA", units: 1, market_value_gbp: 5, instrument_type: "equity" },
            { ticker: "BBB", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "GGG", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "HHH", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "III", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "JJJ", units: 1, market_value_gbp: 15, instrument_type: "equity" },
          ],
        },
      ],
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    // Extended timeout: tie-breaking requires multi-account value aggregation
    // which can exceed the default 1000ms timeout in CI environments.
    expect(
      await screen.findByText("You hold BBB in 2 accounts", {}, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it("falls back to cash drag insight when concentration and duplication are absent", async () => {
    mockAllFetches({
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            { ticker: "AAA", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "BBB", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "CCC", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "DDD", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "CASH.GBP", units: 20, market_value_gbp: 20, instrument_type: "cash" },
          ],
        },
      ],
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    expect(
      await screen.findByText("20.00% of your portfolio is in cash"),
    ).toBeInTheDocument();
  });

  it("prefers concentration over duplication and cash drag", async () => {
    mockAllFetches({
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 80,
          holdings: [
            { ticker: "AAA", units: 1, market_value_gbp: 70, instrument_type: "equity" },
            { ticker: "VWRL.L", units: 1, market_value_gbp: 10, instrument_type: "etf" },
          ],
        },
        {
          owner: "bob",
          account_type: "sipp",
          value_estimate_gbp: 20,
          holdings: [
            { ticker: "VWRL.L", units: 1, market_value_gbp: 10, instrument_type: "etf" },
            { ticker: "CASH.GBP", units: 10, market_value_gbp: 10, instrument_type: "cash" },
          ],
        },
      ],
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    expect(
      await screen.findByText("Top holding AAA is 70.00% of your portfolio"),
    ).toBeInTheDocument();
    expect(screen.queryByText("You hold VWRL.L in 2 accounts")).toBeNull();
    expect(screen.queryByText("10.00% of your portfolio is in cash")).toBeNull();
  });

  it("suppresses cash balances below the cash-drag threshold", async () => {
    mockAllFetches({
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            { ticker: "AAA", units: 1, market_value_gbp: 19.2, instrument_type: "equity" },
            { ticker: "BBB", units: 1, market_value_gbp: 19.2, instrument_type: "equity" },
            { ticker: "CCC", units: 1, market_value_gbp: 19.2, instrument_type: "equity" },
            { ticker: "DDD", units: 1, market_value_gbp: 19.2, instrument_type: "equity" },
            { ticker: "EEE", units: 1, market_value_gbp: 19.2, instrument_type: "equity" },
            { ticker: "CASH.GBP", units: 4, market_value_gbp: 4, instrument_type: "cash" },
          ],
        },
      ],
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await screen.findByText("At a glance");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("shows no insight when concentration, duplication, and cash drag are all absent", async () => {
    mockAllFetches({
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            { ticker: "AAA", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "BBB", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "CCC", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "DDD", units: 1, market_value_gbp: 20, instrument_type: "equity" },
            { ticker: "EEE", units: 1, market_value_gbp: 20, instrument_type: "equity" },
          ],
        },
      ],
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await screen.findByText("At a glance");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("ignores duplicated cash tickers when choosing the duplication insight", async () => {
    mockAllFetches({
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 50,
          holdings: [
            { ticker: "AAA", units: 1, market_value_gbp: 16, instrument_type: "equity" },
            { ticker: "BBB", units: 1, market_value_gbp: 16, instrument_type: "equity" },
            { ticker: "CCC", units: 1, market_value_gbp: 16, instrument_type: "equity" },
            { ticker: "CASH.GBP", units: 2, market_value_gbp: 2, instrument_type: "cash" },
          ],
        },
        {
          owner: "bob",
          account_type: "sipp",
          value_estimate_gbp: 50,
          holdings: [
            { ticker: "DDD", units: 1, market_value_gbp: 16, instrument_type: "equity" },
            { ticker: "EEE", units: 1, market_value_gbp: 16, instrument_type: "equity" },
            { ticker: "FFF", units: 1, market_value_gbp: 16, instrument_type: "equity" },
            { ticker: "CASH.GBP", units: 2, market_value_gbp: 2, instrument_type: "cash" },
          ],
        },
      ],
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await screen.findByText("At a glance");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  const locales = ["en", "fr", "de", "es", "pt", "it"] as const;

  it.each(locales)("renders select group message in %s", async (lng) => {
    await act(async () => {
      await i18n.changeLanguage(lng);
    });
    renderWithConfig(<GroupPortfolioView slug="" owners={ownerFixtures} />);
    expect(await screen.findByText(i18n.t("group.select"))).toBeInTheDocument();
  });

  it.each(locales)("renders error message in %s", async (lng) => {
    await act(async () => {
      await i18n.changeLanguage(lng);
    });
    // Reject every request: the portfolio fetch is not the first one the view
    // sends, and anything left unmocked reaches whatever backend is running
    // locally (#11510).
    vi.spyOn(global, "fetch").mockRejectedValue(new Error("boom"));
    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);
    await waitFor(() => screen.getByText(i18n.t("group.loadError")));
    expect(screen.queryByText(/boom/)).not.toBeInTheDocument();
  });

  it("shows a qualified loading skeleton instead of a bare loading message (#7229)", async () => {
    vi.spyOn(global, "fetch").mockImplementation(
      () => new Promise(() => {})
    );
    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    // The old bare, unqualified "Loading…" string is gone -- replaced by a
    // qualified, screen-reader-announced status plus page-shaped skeletons.
    expect(screen.queryByText(i18n.t("common.loading"))).not.toBeInTheDocument();
    expect(document.querySelectorAll(".animate-pulse").length).toBeGreaterThan(0);

    // Exactly one live region for the whole loading page, not one per
    // skeleton placeholder (regression guard: the KPI tiles alone render 5
    // skeleton instances; only one may carry the accessible announcement).
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(
      screen.getAllByText(i18n.t("group.loadingPortfolio")).length,
    ).toBeGreaterThan(0);
  });

  // Fails the benchmark requests whose URL contains any of `fragments` while
  // `failing.active` is true; everything else uses the standard mocks.
  const mockFailingMetrics = (
    fragments: string[],
    metrics = { alpha: 0.0344, trackingError: 0.025, maxDrawdown: -0.1234 },
  ) => {
    const failing = { active: true };
    const fetchMock = mockAllFetches({ name: "At a glance", accounts: [] }, { metrics });
    const standardImpl = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = toUrlString(input);
      if (failing.active && fragments.some((fragment) => url.includes(fragment))) {
        return Promise.reject(new Error("boom"));
      }
      return standardImpl(input);
    });
    return { failing, fetchMock };
  };
  const metricRequests = (fetchMock: ReturnType<typeof vi.fn>, fragment: string) =>
    fetchMock.mock.calls.filter(([input]) => toUrlString(input as RequestInfo | URL).includes(fragment))
      .length;

  it("keeps the other benchmark tiles when one metric fails (#10793)", async () => {
    mockFailingMetrics(["tracking-error"]);

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    const warning = await screen.findByTestId("group-metrics-unavailable-warning");
    expect(warning).toHaveTextContent("Tracking Error");
    expect(warning).not.toHaveTextContent("Alpha vs Benchmark");
    expect(screen.getByTestId("group-metric-alpha")).toHaveTextContent("3.44%");
    expect(screen.getByTestId("group-metric-max-drawdown")).toHaveTextContent("-12.34%");
    expect(screen.getByTestId("group-metric-tracking-error")).toHaveTextContent("N/A");
  });

  it("retries only the failed benchmark metrics and fills the tiles (#10793)", async () => {
    const user = userEvent.setup();
    const { failing, fetchMock } = mockFailingMetrics(["/alpha", "tracking-error", "max-drawdown"]);

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    const warning = await screen.findByTestId("group-metrics-unavailable-warning");
    for (const label of ["Alpha vs Benchmark", "Tracking Error", "Max Drawdown"]) {
      expect(warning).toHaveTextContent(label);
    }

    failing.active = false;
    await user.click(screen.getByTestId("group-metrics-retry"));

    await waitFor(() =>
      expect(screen.queryByTestId("group-metrics-unavailable-warning")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("group-metric-alpha")).toHaveTextContent("3.44%");
    expect(screen.getByTestId("group-metric-tracking-error")).toHaveTextContent("2.50%");
    expect(screen.getByTestId("group-metric-max-drawdown")).toHaveTextContent("-12.34%");
    expect(metricRequests(fetchMock, "/alpha")).toBe(2);
  });

  it("does not refetch loaded benchmark metrics on Retry, and keeps the banner when Retry fails (#10793)", async () => {
    const user = userEvent.setup();
    const { fetchMock } = mockFailingMetrics(["max-drawdown"]);

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await screen.findByTestId("group-metrics-unavailable-warning");
    await user.click(screen.getByTestId("group-metrics-retry"));

    await waitFor(() => expect(metricRequests(fetchMock, "max-drawdown")).toBe(2));
    await waitFor(() => expect(screen.getByTestId("group-metrics-retry")).not.toBeDisabled());
    expect(screen.getByTestId("group-metrics-unavailable-warning")).toHaveTextContent("Max Drawdown");
    expect(metricRequests(fetchMock, "/alpha")).toBe(1);
    expect(metricRequests(fetchMock, "tracking-error")).toBe(1);
    expect(screen.getByTestId("group-metric-alpha")).toHaveTextContent("3.44%");
  });

  it("keeps cached benchmark values quietly when their background refresh fails (#10793)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dateSpy = vi.spyOn(Date, "now");
    const first = mockFailingMetrics([]);
    const firstView = renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);
    await waitFor(() =>
      expect(screen.getByTestId("group-metric-alpha")).toHaveTextContent("3.44%"),
    );
    firstView.unmount();
    expect(metricRequests(first.fetchMock, "/alpha")).toBe(1);

    // Past the five-minute TTL, so the remount refreshes behind the cached values.
    dateSpy.mockReturnValue(Date.now() + 10 * 60_000);
    const second = mockFailingMetrics(["/alpha", "tracking-error", "max-drawdown"]);
    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await waitFor(() => expect(metricRequests(second.fetchMock, "max-drawdown")).toBe(1));
    await waitFor(() => expect(warnSpy).toHaveBeenCalled());
    expect(screen.getByTestId("group-metric-alpha")).toHaveTextContent("3.44%");
    expect(screen.queryByTestId("group-metrics-unavailable-warning")).not.toBeInTheDocument();
  });

  it("does not show the previous group's benchmark metrics while the new group's are still loading", async () => {
    // The metrics effect runs after the commit and only applies a value it can
    // read from cache. Switching to a group whose metrics are *not* cached
    // therefore left the previous group's alpha rendered under the new group's
    // heading for as long as the request took -- not a frame, but the whole
    // fetch. The portfolio itself is warmed for both groups so the metrics row
    // renders and the switch is what is under test.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const portfolioPayload = { name: "At a glance", accounts: [] };

    mockAllFetches(portfolioPayload, {
      metrics: { alpha: 0.0344, trackingError: 0.025, maxDrawdown: -0.1234 },
    });
    const allView = renderWithConfig(
      <GroupPortfolioView slug="all" owners={ownerFixtures} />,
    );
    await waitFor(() =>
      expect(
        within(screen.getByText("Alpha vs Benchmark").parentElement!)
          .getByText("3.44%"),
      ).toBeInTheDocument(),
    );
    allView.unmount();

    // Warm only the *portfolio* for "adults": its benchmark requests hang, so
    // nothing lands in the metrics cache for that group.
    const fetchMock = mockAllFetches(portfolioPayload);
    const standardImpl = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = toUrlString(input);
      if (url.includes("/performance-group/adults/")) {
        return new Promise(() => {}) as Promise<Response>;
      }
      return standardImpl(input);
    });

    const adultsView = renderWithConfig(
      <GroupPortfolioView slug="adults" owners={ownerFixtures} />,
    );
    await screen.findByText("Alpha vs Benchmark");
    adultsView.unmount();

    function Switcher() {
      const [slug, setSlug] = useState("all");
      return (
        <>
          <button type="button" onClick={() => setSlug("adults")}>
            switch group
          </button>
          <GroupPortfolioView slug={slug} owners={ownerFixtures} />
        </>
      );
    }

    renderWithConfig(<Switcher />);
    const alphaCell = () => screen.getByText("Alpha vs Benchmark").parentElement!;
    expect(within(alphaCell()).getByText("3.44%")).toBeInTheDocument();

    act(() => {
      screen.getByRole("button", { name: "switch group" }).click();
    });

    expect(within(alphaCell()).queryByText("3.44%")).not.toBeInTheDocument();

    warnSpy.mockRestore();
  });

  // Group alpha/tracking error are valid group-scope figures (the backend
  // derives them from the combined group series -- see the docstrings on
  // getGroupAlphaVsBenchmark / getGroupTrackingError in api.ts and the
  // backend test tests/common/test_group_alpha_combined_series.py). This
  // test only pins that the group view renders the API's values rather than
  // blanking them out as N/A; it does not verify aggregation semantics.
  it("renders the group alpha and tracking error values returned by the API, not N/A", async () => {
    mockAllFetches(
      { name: "At a glance", accounts: [] },
      { metrics: { alpha: 0.0344, trackingError: 0.025, maxDrawdown: -0.1234 } },
    );

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await waitFor(() =>
      expect(screen.getByTestId("group-metric-alpha")).toHaveTextContent(
        "3.44%",
      ),
    );
    expect(screen.getByTestId("group-metric-tracking-error")).toHaveTextContent(
      "2.50%",
    );
    expect(screen.getByTestId("group-metric-alpha")).not.toHaveTextContent("N/A");
    expect(
      screen.getByTestId("group-metric-tracking-error"),
    ).not.toHaveTextContent("N/A");
  });

  it("renders fraction metrics returned by the API as percentages (#8570)", async () => {
    const mockPortfolio = { name: "At a glance", accounts: [] };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const fetchMock = mockAllFetches(mockPortfolio, {
      metrics: {
        alpha: 0.0344,
        trackingError: 0.025,
        maxDrawdown: -0.1234,
      },
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) =>
          toUrlString(input as RequestInfo | URL).includes("/alpha"),
        ),
      ).toBe(true),
    );

    const alphaLabel = await screen.findByText("Alpha vs Benchmark");
    await waitFor(() =>
      expect(within(alphaLabel.parentElement!).getByText("3.44%"))
        .toBeInTheDocument(),
    );

    const teLabel = await screen.findByText("Tracking Error");
    await waitFor(() =>
      expect(within(teLabel.parentElement!).getByText("2.50%"))
        .toBeInTheDocument(),
    );

    const mdLabel = await screen.findByText("Max Drawdown");
    await waitFor(() =>
      expect(within(mdLabel.parentElement!).getByText("-12.34%"))
        .toBeInTheDocument(),
    );

    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  // #8570: the old "|x| > 1 means percent, divide by 100" guess is gone.
  // A genuine value above 100% is shown as-is, and an implausible value is
  // N/A with an "unreliable" tooltip -- never silently rescaled.
  it("renders genuine metrics above 100% instead of dividing by 100 (#8570)", async () => {
    mockAllFetches(
      { name: "At a glance", accounts: [] },
      { metrics: { alpha: 1.5, trackingError: 1.5, maxDrawdown: -1 } },
    );

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await waitFor(() =>
      expect(screen.getByTestId("group-metric-alpha")).toHaveTextContent("150.00%"),
    );
    expect(screen.getByTestId("group-metric-tracking-error")).toHaveTextContent("150.00%");
    expect(screen.getByTestId("group-metric-max-drawdown")).toHaveTextContent("-100.00%");
  });

  it.each([
    ["XIRR-style blow-up", { alpha: 14159.17, trackingError: 2.5, maxDrawdown: -1.5 }],
    ["positive drawdown, negative tracking error", { alpha: -11, trackingError: -0.01, maxDrawdown: 0.05 }],
  ])(
    "renders implausible metrics as N/A with an unreliable tooltip (%s, #8570)",
    async (_label, metrics) => {
      mockAllFetches({ name: "At a glance", accounts: [] }, { metrics });

      renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

      await waitFor(() =>
        expect(screen.getByTestId("group-metric-alpha")).toHaveAttribute(
          "data-unreliable",
          "true",
        ),
      );
      for (const id of [
        "group-metric-alpha",
        "group-metric-tracking-error",
        "group-metric-max-drawdown",
      ]) {
        const el = screen.getByTestId(id);
        expect(el).toHaveTextContent(/^N\/A$/);
        expect(el).toHaveAttribute("data-unreliable", "true");
        expect(el).toHaveAttribute("title", expect.stringMatching(/looks unreliable/));
      }
      // The old guess would have shown 141.59% / 2.50% / -1.50% here.
      expect(screen.queryByText("141.59%")).not.toBeInTheDocument();
      expect(screen.queryByText("2.50%")).not.toBeInTheDocument();
    },
  );

  it("shows N/A for invalid performance metrics", async () => {
    const mockPortfolio = { name: "At a glance", accounts: [] };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    mockAllFetches(mockPortfolio, {
      metrics: {
        alpha: null,
        trackingError: null,
        maxDrawdown: null,
      },
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    const alphaLabel = await screen.findByText("Alpha vs Benchmark");
    within(alphaLabel.parentElement!).getByText("N/A");
    const teLabel = await screen.findByText("Tracking Error");
    within(teLabel.parentElement!).getByText("N/A");
    const mdLabel = await screen.findByText("Max Drawdown");
    within(mdLabel.parentElement!).getByText("N/A");
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("shows owner actions only after selecting an owner", async () => {
    const user = userEvent.setup();
    mockAllFetches({
      name: "At a glance",
      accounts: [{
        owner: "alice",
        account_type: "isa",
        value_estimate_gbp: 100,
        holdings: [{ ticker: "AAA", name: "Alpha", units: 1, market_value_gbp: 100 }],
      }],
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    expect(await screen.findByRole("tab", { name: "Alice Example" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Export portfolio as CSV")).not.toBeInTheDocument();
    expect(screen.queryByText("+ Import CSV")).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Alice Example" }));

    expect(screen.getByLabelText("Export portfolio as CSV")).toBeInTheDocument();
    expect(screen.getByLabelText("Export portfolio as PDF")).toBeInTheDocument();
    expect(screen.getByText("+ Import CSV")).toBeInTheDocument();
    // Account creation moved to /accounts (#11615).
    expect(screen.queryByText("Add account")).not.toBeInTheDocument();
    expect(screen.getByText("Edit account")).toBeInTheDocument();
  });

  it("builds owner export CSV with every account in source order", () => {
    expect(buildPortfolioCsv({ owner: "alice", as_of: "2026-08-11", accounts: [
      { owner: "alice", account_type: "isa", currency: "GBP", value_estimate_gbp: 10, holdings: [{ ticker: "ISA1", name: "ISA holding", units: 1, market_value_gbp: 10 }] },
      { owner: "alice", account_type: "sipp", currency: "GBP", value_estimate_gbp: 20, holdings: [{ ticker: "SIP1", name: "SIPP holding", units: 2, market_value_gbp: 20 }] },
    ] })).toBe(
      '"owner","as_of","account_type","ticker","name","units","currency","market_value_gbp","gain_gbp","gain_pct"\r\n' +
      '"alice","2026-08-11","isa","ISA1","ISA holding","1","GBP","10","",""\r\n' +
      '"alice","2026-08-11","sipp","SIP1","SIPP holding","2","GBP","20","",""\r\n',
    );
  });

  it("keeps owner tabs but hides exports in family MVP mode", async () => {
    const user = userEvent.setup();
    mockAllFetches({ accounts: [{ owner: "alice", account_type: "isa", value_estimate_gbp: 0, holdings: [] }] });
    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />, { familyMvpEnabled: true });
    const ownerTab = await screen.findByRole("tab", { name: "Alice Example" });
    await user.click(ownerTab);
    expect(ownerTab).toBeInTheDocument();
    expect(screen.queryByLabelText("Export portfolio as CSV")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Export portfolio as PDF")).not.toBeInTheDocument();
    expect(screen.getByText("+ Import CSV")).toBeInTheDocument();
  });

  it("shows owner compliance warnings only after selecting that owner", async () => {
    const user = userEvent.setup();
    mockAllFetches(
      { accounts: [{ owner: "alice", account_type: "isa", value_estimate_gbp: 0, holdings: [] }] },
      { complianceWarnings: [{ code: "limit", message: "Warning" }] },
    );
    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);
    expect(screen.queryByText("View compliance warnings")).not.toBeInTheDocument();
    await user.click(await screen.findByRole("tab", { name: "Alice Example" }));
    expect(await screen.findByRole("link", { name: "View compliance warnings" })).toHaveAttribute("href", "/trade-compliance/alice");
  });

  it("surfaces compliance lookup failures", async () => {
    const user = userEvent.setup();
    mockAllFetches(
      { accounts: [{ owner: "alice", account_type: "isa", value_estimate_gbp: 0, holdings: [] }] },
      { complianceFails: true },
    );
    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);
    await user.click(await screen.findByRole("tab", { name: "Alice Example" }));
    expect(await screen.findByText("Unable to load compliance warnings.")).toHaveAttribute("role", "alert");
  });

  it("does not fetch compliance or show a lookup-failure message when the trade-compliance tab is disabled", async () => {
    const user = userEvent.setup();
    const fetchMock = mockAllFetches(
      { accounts: [{ owner: "alice", account_type: "isa", value_estimate_gbp: 0, holdings: [] }] },
      { complianceFails: true },
    );
    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />, {
      tabs: { ...defaultConfig.tabs, "trade-compliance": false },
    });
    await user.click(await screen.findByRole("tab", { name: "Alice Example" }));
    await waitFor(() => {
      expect(screen.getByLabelText("Export portfolio as CSV")).toBeInTheDocument();
    });
    expect(screen.queryByText("Unable to load compliance warnings.")).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/compliance/"))).toBe(false);
  });

  it("renders instantly from cache when the user navigates away and back", async () => {
    // The complaint this cache was built for: leaving the overview and
    // returning re-paid a cold load (/portfolio-group/all measured at ~10.7s
    // in #7215) behind a blank skeleton, even seconds after the same data had
    // been on screen.
    const cachedPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            { units: 1, cost_basis_gbp: 80, market_value_gbp: 100, day_change_gbp: 5 },
          ],
        },
      ],
    };
    const fetchMock = mockAllFetches(cachedPortfolio);
    const requestCount = (fragment: string) =>
      fetchMock.mock.calls.filter(([input]) =>
        toUrlString(input as RequestInfo | URL).includes(fragment),
      ).length;
    const portfolioRequests = () =>
      fetchMock.mock.calls.filter(([input]) => {
        const url = toUrlString(input as RequestInfo | URL);
        return url.includes("/portfolio-group/all") && !url.includes("/instruments");
      }).length;

    const first = renderWithConfig(
      <GroupPortfolioView slug="all" owners={ownerFixtures} />,
    );
    await screen.findByRole("tab", { name: "Alice Example" });

    const afterFirstVisit = {
      portfolio: portfolioRequests(),
      alpha: requestCount("/alpha"),
      trackingError: requestCount("tracking-error"),
      maxDrawdown: requestCount("max-drawdown"),
      groupings: requestCount("/instrument/admin/groupings"),
    };
    expect(afterFirstVisit.portfolio).toBeGreaterThan(0);

    first.unmount();
    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    // Synchronous, before any await: the owner table is present on the first
    // commit of the remount, so there is no skeleton frame to see.
    expect(
      screen.getByRole("tab", { name: "Alice Example" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Loading your portfolio/i),
    ).not.toBeInTheDocument();

    // And nothing went back to the network for data fetched moments ago.
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    expect(portfolioRequests()).toBe(afterFirstVisit.portfolio);
    expect(requestCount("/alpha")).toBe(afterFirstVisit.alpha);
    expect(requestCount("tracking-error")).toBe(afterFirstVisit.trackingError);
    expect(requestCount("max-drawdown")).toBe(afterFirstVisit.maxDrawdown);
    expect(requestCount("/instrument/admin/groupings")).toBe(
      afterFirstVisit.groupings,
    );
  });

  it("refetches after position and import mutations", async () => {
    const user = userEvent.setup();
    Element.prototype.scrollIntoView = vi.fn();
    const fetchMock = mockAllFetches({ accounts: [{ owner: "alice", account_type: "isa", value_estimate_gbp: 0, holdings: [] }] });
    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);
    await user.click(await screen.findByRole("tab", { name: "Alice Example" }));
    const portfolioRequestCount = () => fetchMock.mock.calls.filter(([input]) => {
      const url = toUrlString(input as RequestInfo | URL);
      return url.includes("/portfolio-group/all") && !url.includes("/instruments");
    }).length;
    const initialRequests = portfolioRequestCount();

    await user.click(screen.getByRole("button", { name: /add position/i }));
    const positionForm = screen.getByRole("form", { name: /^add position$/i });
    await user.type(within(positionForm).getByLabelText(/ticker/i), "VWRL");
    await user.type(within(positionForm).getByLabelText(/^units$/i), "1");
    await user.type(within(positionForm).getByLabelText(/price/i), "100");
    // Add position is two-step: the first submit previews (dry run), the second saves.
    await user.click(within(positionForm).getByRole("button", { name: /^preview$/i }));
    await user.click(await within(positionForm).findByRole("button", { name: /^add position$/i }));
    await screen.findByRole("tab", { name: "Alice Example" });

    await user.click(screen.getByRole("button", { name: /import csv/i }));
    await user.selectOptions(screen.getByLabelText(/provider/i), "hargreaves");
    await user.upload(screen.getByLabelText(/csv file/i), new File(["ticker,qty\nVWRL,1"], "holdings.csv", { type: "text/csv" }));
    await user.click(screen.getByRole("button", { name: /^import$/i }));
    await screen.findByRole("tab", { name: "Alice Example" });

    // Account creation moved to /accounts (#11615), so only the two remaining
    // mutations here are expected to refetch the group portfolio.
    await waitFor(() => expect(portfolioRequestCount()).toBe(initialRequests + 2));
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    expect(portfolioRequestCount()).toBe(initialRequests + 2);
  });

  it("defaults to one aggregated row per ticker while keeping account and category views available", async () => {
    const user = userEvent.setup();
    mockAllFetches({
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 50,
          holdings: [{ ticker: "AAA", units: 1, market_value_gbp: 50 }],
        },
        {
          owner: "alice",
          account_type: "sipp",
          value_estimate_gbp: 75,
          holdings: [{ ticker: "AAA", units: 2, market_value_gbp: 75 }],
        },
      ],
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    expect(await screen.findAllByRole("button", { name: "AAA" })).toHaveLength(1);
    expect(screen.getByRole("radio", { name: "Rollup" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Category" })).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "Flat" }));
    expect(await screen.findAllByRole("button", { name: "AAA" })).toHaveLength(2);
  });

  it("hides the display-mode toggle and keeps flat mode forced in family MVP even with duplicate lots", async () => {
    const mockPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 50,
          holdings: [{ ticker: "AAA", units: 1, market_value_gbp: 50 }],
        },
        {
          owner: "alice",
          account_type: "sipp",
          value_estimate_gbp: 100,
          holdings: [{ ticker: "AAA", units: 2, market_value_gbp: 100 }],
        },
      ],
    };
    const fetchMock = mockAllFetches(mockPortfolio);

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />, {
      familyMvpEnabled: true,
    });

    // Two distinct lots for the same ticker must render as two rows; a forced
    // rollup would incorrectly collapse them into one aggregated row.
    expect(await screen.findAllByRole("button", { name: "AAA" })).toHaveLength(2);
    expect(screen.queryByRole("radio", { name: "Rollup" })).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Flat" })).not.toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([input]) =>
        toUrlString(input as RequestInfo | URL).endsWith("/instruments"),
      ),
    ).toBe(false);
  });

  it("falls back to Ungrouped and still shows correct money for a rollup ticker missing instrument enrichment", async () => {
    const user = userEvent.setup();
    const mockPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            { ticker: "AAA", units: 1, market_value_gbp: 60, gain_gbp: 0 },
            { ticker: "BBB", units: 1, market_value_gbp: 40, gain_gbp: 0 },
          ],
        },
      ],
    };
    // BBB is deliberately absent from the instruments payload to simulate a
    // join miss (§3: the row still shows correct money).
    const instruments = {
      [instrumentKey()]: [
        { ticker: "AAA", name: "Alpha", units: 1, market_value_gbp: 60, gain_gbp: 0, grouping: "Equity" },
      ],
    };
    const fetchMock = mockAllFetches(mockPortfolio, { instruments });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) =>
          toUrlString(input as RequestInfo | URL).endsWith("/instruments"),
        ),
      ).toBe(true),
    );

    await user.click(await screen.findByRole("radio", { name: "Category" }));
    await user.click(await screen.findByRole("button", { name: "Toggle Ungrouped" }));
    const bbbRow = (await screen.findByRole("button", { name: "BBB" })).closest("tr")!;
    expect(within(bbbRow).getAllByText("£40.00").length).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: "Toggle Equity" }));
    const aaaRow = (await screen.findByRole("button", { name: "AAA" })).closest("tr")!;
    expect(within(aaaRow).getAllByText("£60.00").length).toBeGreaterThan(0);
  });

  it("keeps holdings, owner totals and the summary at stored prices under live quotes (#12074)", async () => {
    const mockPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            { ticker: "AAA.L", units: 10, current_price_gbp: 6, market_value_gbp: 60, gain_gbp: 0 },
            { ticker: "BBB.L", units: 1, current_price_gbp: 40, market_value_gbp: 40, gain_gbp: 0 },
          ],
        },
      ],
    };
    mockAllFetches(mockPortfolio, {
      liveQuotes: {
        "AAA.L": {
          price: 7,
          price_gbp: 7,
          currency: "GBP",
          previous_close: 6,
          change_pct: (1 / 6) * 100,
          timestamp: "2026-10-08T10:15:00Z",
          market_state: "REGULAR",
          is_stale: false,
        },
      },
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    // AAA.L is quoted at £7 against a £6 close: up £10 today. Values stay stored.
    await waitFor(() =>
      expect(screen.getByTestId("portfolio-sentence")).toHaveTextContent("up £10.00"),
    );
    expect(screen.getAllByText("£100.00").length).toBeGreaterThan(0);
    expect(screen.getAllByText("£60.00").length).toBeGreaterThan(0);
    expect(screen.queryByText("£110.00")).not.toBeInTheDocument();
    expect(screen.queryByText("£70.00")).not.toBeInTheDocument();
  });

  it("takes no live today change for a past pricing date (#10819)", async () => {
    const user = userEvent.setup();
    const mockPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            { ticker: "AAA.L", units: 10, current_price_gbp: 6, market_value_gbp: 60, gain_gbp: 0 },
            { ticker: "BBB.L", units: 1, current_price_gbp: 40, market_value_gbp: 40, gain_gbp: 0 },
          ],
        },
      ],
    };
    const fetchMock = mockAllFetches(mockPortfolio, {
      liveQuotes: {
        "AAA.L": {
          price: 7,
          price_gbp: 7,
          currency: "GBP",
          previous_close: 6,
          change_pct: (1 / 6) * 100,
          timestamp: "2026-10-08T10:15:00Z",
          market_state: "REGULAR",
          is_stale: false,
        },
      },
    });
    const liveQuoteCalls = () =>
      fetchMock.mock.calls.filter(([input]) =>
        toUrlString(input as RequestInfo | URL).includes("/prices/live/quotes"),
      ).length;

    const { container } = renderWithConfig(
      <GroupPortfolioView slug="all" owners={ownerFixtures} />,
    );
    const sentence = () => screen.getByTestId("portfolio-sentence");
    await waitFor(() => expect(sentence()).toHaveTextContent("up £10.00"));

    const callsBeforeDateChange = liveQuoteCalls();
    const dateInput = container.querySelector('input[type="date"]') as HTMLInputElement;
    fireEvent.change(dateInput, { target: { value: "2026-06-30" } });

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) =>
          toUrlString(input as RequestInfo | URL).includes("as_of=2026-06-30"),
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(sentence()).not.toHaveTextContent("up £10.00"));
    // No live quote request is made while the past pricing date is active.
    const callsWhileHistorical = liveQuoteCalls();
    expect(callsWhileHistorical).toBe(callsBeforeDateChange);

    // "Reset to latest" restores the live today change.
    await user.click(screen.getByRole("button", { name: "Reset to latest" }));
    await waitFor(() => expect(sentence()).toHaveTextContent("up £10.00"));
    expect(liveQuoteCalls()).toBeGreaterThan(callsWhileHistorical);
  });

  it("groups holdings by instrument sector in Sector mode (#8486)", async () => {
    const user = userEvent.setup();
    const mockPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            { ticker: "AAA", units: 1, market_value_gbp: 60, gain_gbp: 0 },
            { ticker: "BBB", units: 1, market_value_gbp: 40, gain_gbp: 0 },
          ],
        },
      ],
    };
    // BBB has no sector anywhere, so it must land in the unknown-sector bucket.
    const instruments = {
      [instrumentKey()]: [
        { ticker: "AAA", name: "Alpha", units: 1, market_value_gbp: 60, gain_gbp: 0, sector: "Financials" },
      ],
    };
    const fetchMock = mockAllFetches(mockPortfolio, { instruments });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) =>
          toUrlString(input as RequestInfo | URL).endsWith("/instruments"),
        ),
      ).toBe(true),
    );

    await user.click(await screen.findByRole("radio", { name: "Sector" }));
    await user.click(await screen.findByRole("button", { name: "Toggle Financials" }));
    expect(await screen.findByRole("button", { name: "AAA" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Toggle Unknown sector" }));
    expect(await screen.findByRole("button", { name: "BBB" })).toBeInTheDocument();
  });

  it("opens the InstrumentDetail drawer on ticker click without navigating away", async () => {
    const user = userEvent.setup();
    const mockPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 60,
          holdings: [{ ticker: "ZZZ", units: 1, market_value_gbp: 60 }],
        },
      ],
    };
    mockAllFetches(mockPortfolio);

    const LocationDisplay = () => {
      const location = useLocation();
      return <div data-testid="location-display">{location.pathname}</div>;
    };

    render(
      <MemoryRouter initialEntries={["/portfolio/all"]}>
        <TestProvider>
          <GroupPortfolioView slug="all" owners={ownerFixtures} />
        </TestProvider>
        <LocationDisplay />
      </MemoryRouter>,
    );

    await user.click(await screen.findByRole("button", { name: "ZZZ" }));

    expect(screen.getByText("Details for ZZZ")).toBeInTheDocument();
    expect(screen.getByTestId("location-display")).toHaveTextContent("/portfolio/all");

    await user.click(screen.getByRole("button", { name: "Close instrument details" }));
    expect(screen.queryByText("Details for ZZZ")).not.toBeInTheDocument();
  });

  it("opens the research page instead of the drawer when workspace tabs are on", async () => {
    const user = userEvent.setup();
    mockAllFetches({
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 60,
          holdings: [{ ticker: "ZZZ", units: 1, market_value_gbp: 60 }],
        },
      ],
    });

    // setupTests.ts swaps useNavigate for one shared mock; grab it here.
    let navigate: ReturnType<typeof useNavigate> | undefined;
    const NavigateProbe = () => {
      navigate = useNavigate();
      return null;
    };

    render(
      <MemoryRouter initialEntries={["/portfolio/all"]}>
        <WorkspaceTabsContext.Provider
          value={{
            enabled: true,
            setEnabled: () => {},
            tabs: [],
            activeId: "",
            openCurrentInNewTab: () => {},
            selectTab: () => {},
            closeTab: () => {},
            refreshActive: () => {},
            refreshNonce: 0,
          }}
        >
          <TestProvider>
            <GroupPortfolioView slug="all" owners={ownerFixtures} />
          </TestProvider>
        </WorkspaceTabsContext.Provider>
        <NavigateProbe />
      </MemoryRouter>,
    );

    await user.click(await screen.findByRole("button", { name: "ZZZ" }));

    expect(navigate).toHaveBeenCalledWith("/research/ZZZ");
    expect(screen.queryByText("Details for ZZZ")).not.toBeInTheDocument();
  });

  it("renders family-level charts and metrics only at All family scope, not at owner scope", async () => {
    const mockPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            { ticker: "AAA", units: 1, market_value_gbp: 100, instrument_type: "equity" },
          ],
        },
      ],
    };
    mockAllFetches(mockPortfolio, { metrics: { alpha: 5, trackingError: 2, maxDrawdown: 10 } });

    const { unmount } = render(
      <MemoryRouter initialEntries={["/"]}>
        <TestProvider>
          <GroupPortfolioView slug="all" owners={ownerFixtures} />
        </TestProvider>
      </MemoryRouter>,
    );

    // TopMoversSummary fetches its own data independently of the portfolio
    // call (see #7229) and can resolve before or after it, so it is no
    // longer a reliable signal that the portfolio-derived tiles below have
    // also finished loading -- each assertion waits for its own content.
    expect(await screen.findByTestId("top-movers-summary")).toBeInTheDocument();
    expect(await screen.findByText("Alpha vs Benchmark")).toBeInTheDocument();
    expect(screen.getByText("Tracking Error")).toBeInTheDocument();

    unmount();
    render(
      <MemoryRouter initialEntries={["/?owner=alice"]}>
        <TestProvider>
          <GroupPortfolioView slug="all" owners={ownerFixtures} />
        </TestProvider>
      </MemoryRouter>,
    );

    await screen.findByRole("tab", { name: "Alice Example" });

    expect(screen.queryByTestId("top-movers-summary")).not.toBeInTheDocument();
    expect(screen.queryByText("Alpha vs Benchmark")).not.toBeInTheDocument();
    expect(screen.queryByText("Tracking Error")).not.toBeInTheDocument();
  });

  it("renders owner sector contributions from the owner-scoped endpoint", async () => {
    const getOwnerSectorContributions = vi
      .spyOn(api, "getOwnerSectorContributions")
      .mockResolvedValue([{ sector: "Technology", gain_gbp: 12 }]);
    const fetchMock = mockAllFetches(
      {
        name: "At a glance",
        accounts: [
          { owner: "alice", account_type: "isa", value_estimate_gbp: 100, holdings: [] },
        ],
      },
      {
        sectorContributions: [{ sector: "Technology", gain_gbp: 12 }],
        regionContributions: [{ region: "Europe", gain_gbp: 8 }],
      },
    );

    render(
      <MemoryRouter initialEntries={["/?owner=alice"]}>
        <TestProvider>
          <GroupPortfolioView slug="all" owners={ownerFixtures} />
        </TestProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Technology")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sector" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Region" })).not.toBeInTheDocument();
    expect(screen.queryByText("Europe")).not.toBeInTheDocument();
    expect(getOwnerSectorContributions).toHaveBeenCalledWith(
      "alice",
      { asOf: undefined },
    );
    expect(
      fetchMock.mock.calls.some(([input]) =>
        toUrlString(input).includes("region-contributions"),
      ),
    ).toBe(false);
  });

  it("lists every contribution category, largest gain first", async () => {
    const sectors = [
      { sector: "Utilities", gain_gbp: -900 },
      { sector: "Financials", gain_gbp: 3500 },
      { sector: "Real Estate", gain_gbp: -50 },
      { sector: "Multi-sector", gain_gbp: 41000 },
      { sector: "Energy", gain_gbp: 1200 },
    ];
    vi.spyOn(api, "getOwnerSectorContributions").mockResolvedValue(sectors);
    mockAllFetches({
      name: "At a glance",
      accounts: [
        { owner: "alice", account_type: "isa", value_estimate_gbp: 100, holdings: [] },
      ],
    });

    const { container } = render(
      <MemoryRouter initialEntries={["/?owner=alice"]}>
        <TestProvider>
          <GroupPortfolioView slug="all" owners={ownerFixtures} />
        </TestProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Multi-sector")).toBeInTheDocument();
    const names = new Set(sectors.map((row) => row.sector));
    const labels = await waitFor(() => {
      const values = Array.from(
        container.querySelectorAll(".recharts-cartesian-axis-tick-value"),
      )
        .map((el) => el.textContent ?? "")
        .filter((value) => names.has(value));
      expect(values).toHaveLength(sectors.length);
      return values;
    });
    // Category labels sit on the Y axis (horizontal bars), so none are dropped
    // for lack of width, and the ranking reads top-to-bottom.
    expect(labels).toEqual([
      "Multi-sector",
      "Financials",
      "Energy",
      "Real Estate",
      "Utilities",
    ]);
  });

  it.each([
    { relative: true, tick: /%$/, hidden: /^-?[\d,]+$/ },
    { relative: false, tick: /^-?[\d,]+$/, hidden: /%$/ },
  ])(
    "plots sector contribution in % only under relative view ($relative) (#10022)",
    async ({ relative, tick, hidden }) => {
      vi.spyOn(api, "getOwnerSectorContributions").mockResolvedValue([
        { sector: "Technology", gain_gbp: 12000, contribution_pct: 12, market_value_gbp: 0, cost_gbp: 0 },
      ]);
      mockAllFetches({
        name: "At a glance",
        accounts: [
          { owner: "alice", account_type: "isa", value_estimate_gbp: 100, holdings: [] },
        ],
      });

      const { container } = render(
        <MemoryRouter initialEntries={["/?owner=alice"]}>
          <TestProvider config={{ relativeViewEnabled: relative }}>
            <GroupPortfolioView slug="all" owners={ownerFixtures} />
          </TestProvider>
        </MemoryRouter>,
      );

      expect(await screen.findByText("Technology")).toBeInTheDocument();
      const ticks = await waitFor(() => {
        // Recharts renders tick labels in a shared layer; drop the X-axis label.
        const values = Array.from(
          container.querySelectorAll(".recharts-cartesian-axis-tick-value"),
        )
          .map((el) => el.textContent ?? "")
          .filter((value) => value !== "Technology");
        expect(values.length).toBeGreaterThan(0);
        return values;
      });
      expect(ticks.every((value) => tick.test(value))).toBe(true);
      expect(ticks.some((value) => hidden.test(value))).toBe(false);
      // Relative view plots gain/cost %, so the £ gain's scale never appears.
      expect(ticks.some((value) => /12,?000/.test(value))).toBe(!relative);
      // Pin the scale, not just the suffix (#10048): the backend's
      // `_aggregate_by_field` stores contribution_pct in percentage points
      // (gain / total cost * 100), so 12 must render as "12.0%". A formatter
      // that treated it as a fraction would render "1,200.0%" (×100) and one
      // that divided it down would top out at "0.1%"; both fail here.
      expect(ticks.includes("12.0%")).toBe(relative);
    },
  );

  it("keeps the current path and unrelated query parameters when changing scope", async () => {
    const user = userEvent.setup();
    mockAllFetches({
      name: "At a glance",
      accounts: [
        { owner: "alice", account_type: "isa", value_estimate_gbp: 100, holdings: [] },
      ],
    });

    const RouteDisplay = () => {
      const location = useLocation();
      return <output data-testid="scope-route">{`${location.pathname}${location.search}`}</output>;
    };

    render(
      <MemoryRouter initialEntries={["/?period=1y"]}>
        <TestProvider>
          <GroupPortfolioView slug="all" owners={ownerFixtures} />
        </TestProvider>
        <RouteDisplay />
      </MemoryRouter>,
    );

    await user.click(await screen.findByRole("tab", { name: "Alice Example" }));
    expect(screen.getByTestId("scope-route")).toHaveTextContent(
      "/?period=1y&owner=alice",
    );

    await user.click(screen.getByRole("tab", { name: "ISA" }));
    expect(screen.getByTestId("scope-route")).toHaveTextContent(
      "/?period=1y&owner=alice&account=isa",
    );
  });

  it("removes an invalid account without dropping other URL state", async () => {
    mockAllFetches({
      name: "At a glance",
      accounts: [
        { owner: "alice", account_type: "isa", value_estimate_gbp: 100, holdings: [] },
      ],
    });

    const RouteDisplay = () => {
      const location = useLocation();
      return <output data-testid="scope-route">{`${location.pathname}${location.search}`}</output>;
    };

    render(
      <MemoryRouter
        initialEntries={["/portfolio/all?period=1y&owner=alice&account=invalid"]}
      >
        <TestProvider>
          <GroupPortfolioView slug="all" owners={ownerFixtures} />
        </TestProvider>
        <RouteDisplay />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("scope-route")).toHaveTextContent(
        "/portfolio/all?period=1y&owner=alice",
      ),
    );
  });

  it("falls back to family scope when the URL owner is invalid", async () => {
    mockAllFetches({
      name: "At a glance",
      accounts: [
        { owner: "alice", account_type: "isa", value_estimate_gbp: 100, holdings: [] },
      ],
    });

    const RouteDisplay = () => {
      const location = useLocation();
      return <output data-testid="scope-route">{`${location.pathname}${location.search}`}</output>;
    };

    render(
      <MemoryRouter initialEntries={["/?period=1y&owner=invalid&account=isa"]}>
        <TestProvider>
          <GroupPortfolioView slug="all" owners={ownerFixtures} />
        </TestProvider>
        <RouteDisplay />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("scope-route")).toHaveTextContent("/?period=1y"),
    );
  });

  it("shows the consolidated no-price-history notice once via the embedded holdings table", async () => {
    const mockPortfolio = {
      name: "At a glance",
      accounts: [
        {
          owner: "alice",
          account_type: "isa",
          value_estimate_gbp: 100,
          holdings: [
            {
              ticker: "NOHIST.L",
              name: "No History Plc",
              units: 1,
              cost_basis_gbp: 80,
              market_value_gbp: 100,
            },
          ],
        },
      ],
    };
    const fetchMock = mockAllFetches(mockPortfolio);
    const originalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = toUrlString(input);
      if (url.includes("/instrument/batch")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            instruments: {},
            empty: ["NOHIST.L"],
            unknown: [],
          }),
        } as Response);
      }
      if (url.includes("/instrument/?ticker=")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            prices: [],
            mini: { 7: [], 30: [], 180: [] },
            positions: [],
          }),
        } as Response);
      }
      return originalFetch(input);
    });

    renderWithConfig(<GroupPortfolioView slug="all" owners={ownerFixtures} />);

    // The notice is rendered by HoldingsTable, which GroupPortfolioView embeds
    // in every display mode; exactly one notice must appear (no duplication).
    expect(
      await screen.findByText("1 instrument has no price history"),
    ).toBeInTheDocument();
    expect(screen.getAllByText("1 instrument has no price history")).toHaveLength(1);
  });
});

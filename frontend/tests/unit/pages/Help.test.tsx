import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, vi, afterEach } from "vitest";
import i18n from "@/i18n";
import Help from "@/pages/Help";
import { configContext, type ConfigContextValue } from "@/ConfigContext";

const DEFAULT_ISSUES_URL = "https://github.com/leonarduk/allotmint/issues/new";

describe("Help page", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("explains what the main pages do, links the metrics glossary, and links how to report a problem", () => {
    render(<Help />, { wrapper: MemoryRouter });

    expect(
      screen.getByRole("heading", { name: i18n.t("help.title", "Help & Getting Started") }),
    ).toBeInTheDocument();

    // A page description with a link back to that page (#7226). Its own
    // dedicated title ("Dashboard"), not app.modes.group ("Overview") -- that
    // key already resolves to different text elsewhere in the app.
    const dashboardLink = screen.getByRole("link", {
      name: i18n.t("help.pages.dashboardTitle", "Dashboard"),
    });
    expect(dashboardLink).toHaveAttribute("href", "/?group=all");

    // Links the metrics glossary rather than rebuilding it (#7230 makes it
    // reachable elsewhere; this page just points at it).
    const glossaryLink = screen.getByRole("link", {
      name: i18n.t("help.glossaryLink", "Open the metrics glossary"),
    });
    expect(glossaryLink).toHaveAttribute("href", "/metrics-explained");

    // A way to report a problem. When VITE_ISSUE_TRACKER_URL is unset the
    // link falls back to the default GitHub issues URL.
    const reportLink = screen.getByRole("link", {
      name: i18n.t("help.reportLink", "Open a GitHub issue"),
    });
    expect(reportLink).toHaveAttribute("href", DEFAULT_ISSUES_URL);
  });

  it("states the tax rules year and when it was checked (#12099)", () => {
    render(<Help />, { wrapper: MemoryRouter });

    expect(
      screen.getByRole("heading", { name: i18n.t("help.taxRules.title") }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        i18n.t("help.taxRules.body", {
          rulesYear: "2026/27",
          from: "6 April 2026",
          to: "5 April 2027",
          checkedOn: "11 December 2026",
        }),
      ),
    ).toBeInTheDocument();
  });

  it("opens with a retirement start-here and describes the forecast fully (#11890)", () => {
    render(<Help />, { wrapper: MemoryRouter });

    expect(
      screen.getByRole("heading", { name: /Planning for retirement: start here/ }),
    ).toBeInTheDocument();
    expect(screen.getByText(/household budget/i)).toBeInTheDocument();
    expect(
      screen.queryByText("Project pension contributions and value forward in time."),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /Open the retirement terms/ }),
    ).toHaveAttribute("href", "/metrics-explained#retirement-terms");
  });

  it("shows where to check things with official services (#12133)", () => {
    render(<Help />, { wrapper: MemoryRouter });

    expect(
      screen.getByRole("heading", { name: /Check this elsewhere/ }),
    ).toBeInTheDocument();
  });

  it("links the guided setup from the retirement start-here (#12078)", () => {
    const { unmount } = render(<Help />, { wrapper: MemoryRouter });
    expect(
      screen.getByRole("link", {
        name: i18n.t("help.startHere.setupLink", "Set up your plan"),
      }),
    ).toHaveAttribute("href", "/pension/setup");
    unmount();

    render(
      <configContext.Provider
        value={
          {
            tabs: {} as ConfigContextValue["tabs"],
            disabledTabs: ["pension"],
          } as ConfigContextValue
        }
      >
        <Help />
      </configContext.Provider>,
      { wrapper: MemoryRouter },
    );
    expect(
      screen.queryByRole("link", {
        name: i18n.t("help.startHere.setupLink", "Set up your plan"),
      }),
    ).toBeNull();
  });

  it("describes Trading Rules as trading rules, not profile/display settings (#7788)", () => {
    render(<Help />, { wrapper: MemoryRouter });

    expect(
      screen.getByRole("link", { name: i18n.t("app.modes.settings") }),
    ).toHaveAttribute("href", "/trading-rules");
    expect(screen.getByText(/minimum holding period/i)).toBeInTheDocument();
    expect(
      screen.queryByText(/currency and display preferences/i),
    ).not.toBeInTheDocument();
  });

  it("describes Sector Analysis as the grouped holdings table, not a single instrument (#10757)", () => {
    // Instruments is a tab of Portfolio performance (#12003), so Help lists it
    // on its own only where that page is switched off.
    const config = {
      tabs: { instrument: true, performance: false },
      disabledTabs: [],
    } as unknown as ConfigContextValue;
    render(
      <configContext.Provider value={config}>
        <Help />
      </configContext.Provider>,
      { wrapper: MemoryRouter },
    );

    expect(
      screen.getByRole("link", { name: i18n.t("app.modes.instrument") }),
    ).toHaveAttribute("href", "/instrument");
    expect(screen.getByText(/grouped by sector/i)).toBeInTheDocument();
    expect(screen.queryByText(/single instrument/i)).not.toBeInTheDocument();
  });

  it("uses VITE_ISSUE_TRACKER_URL for the report link when set", async () => {
    vi.stubEnv("VITE_ISSUE_TRACKER_URL", "https://tracker.example.com/new-issue");
    vi.resetModules();

    const { default: HelpWithEnv } = await import("@/pages/Help");
    render(<HelpWithEnv />, { wrapper: MemoryRouter });

    const reportLink = screen.getByRole("link", {
      name: i18n.t("help.reportLink", "Open a GitHub issue"),
    });
    expect(reportLink).toHaveAttribute(
      "href",
      "https://tracker.example.com/new-issue",
    );
  });

  it("does not link a page whose tab is disabled (#7226)", () => {
    // Mirrors this repo's own config.yaml (transactions/reports/taxtools:
    // false) -- a Help page with dead links is worse than no Help page at
    // all, per the issue.
    const config: ConfigContextValue = {
      relativeViewEnabled: false,
      disabledTabs: ["transactions", "reports", "taxtools"],
      tabs: {
        group: true,
        market: true,
        movers: true,
        instrument: true,
        performance: true,
        transactions: false,
        trading: true,
        screener: true,
        watchlist: true,
        allocation: true,
        rebalance: true,
        reports: false,
        pension: true,
        taxtools: false,
        research: true,
        settings: true,
        alertsettings: true,
      },
      theme: "system",
      reportingCurrency: "GBP",
      refreshConfig: async () => {},
      setRelativeViewEnabled: () => {},
    };
    render(
      <configContext.Provider value={config}>
        <Help />
      </configContext.Provider>,
      { wrapper: MemoryRouter },
    );

    expect(
      screen.queryByRole("link", { name: i18n.t("app.modes.transactions") }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: i18n.t("app.modes.reports") }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: i18n.t("app.modes.taxtools") }),
    ).not.toBeInTheDocument();

    // A still-enabled page keeps its link.
    expect(
      screen.getByRole("link", {
        name: i18n.t("help.pages.marketsOverviewTitle"),
      }),
    ).toBeInTheDocument();
  });

  it("hides the glossary link when /metrics-explained is not mounted (#7476)", () => {
    // The glossary route is mounted with the advanced-analytics routes,
    // which follow the `scenario` tab (main.tsx). Linking it here when that
    // tab is off would send users to a dead route.
    const config: ConfigContextValue = {
      relativeViewEnabled: false,
      disabledTabs: ["scenario"],
      tabs: { scenario: false },
      theme: "system",
      reportingCurrency: "GBP",
      refreshConfig: async () => {},
      setRelativeViewEnabled: () => {},
    };
    render(
      <configContext.Provider value={config}>
        <Help />
      </configContext.Provider>,
      { wrapper: MemoryRouter },
    );

    expect(
      screen.queryByRole("link", {
        name: i18n.t("help.glossaryLink", "Open the metrics glossary"),
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(i18n.t("help.glossaryTitle", "Metrics glossary")),
    ).not.toBeInTheDocument();
    // The rest of the page is unaffected.
    expect(
      screen.getByRole("link", {
        name: i18n.t("help.reportLink", "Open a GitHub issue"),
      }),
    ).toBeInTheDocument();
  });
});

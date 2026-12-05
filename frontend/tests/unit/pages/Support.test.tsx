import { render, screen, within, act, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockGetConfig = vi.hoisted(() => vi.fn());
const mockUpdateConfig = vi.hoisted(() => vi.fn());
const mockGetOwners = vi.hoisted(() => vi.fn());
const mockSavePushSubscription = vi.hoisted(() => vi.fn());
const mockDeletePushSubscription = vi.hoisted(() => vi.fn());
const mockCheckPortfolioHealth = vi.hoisted(() => vi.fn());
const mockFetch = vi.hoisted(() => vi.fn());
const mockRefreshPrices = vi.hoisted(() => vi.fn());
const mockGetRefreshPricesProgress = vi.hoisted(() => vi.fn());
const mockGetMcpTools = vi.hoisted(() => vi.fn());
const mockGetAppUpdateStatus = vi.hoisted(() => vi.fn());
const mockGetMcpServerStatus = vi.hoisted(() => vi.fn());
const mockGetDataSyncStatus = vi.hoisted(() => vi.fn());
const mockClearFetchCache = vi.hoisted(() => vi.fn());

vi.mock("@/utils/fetchCache", async () => {
  const actual = await vi.importActual<typeof import("@/utils/fetchCache")>("@/utils/fetchCache");
  return { ...actual, clearFetchCache: mockClearFetchCache };
});

vi.mock("@/api", async () => {
  const actual = await vi.importActual<typeof import("@/api")>("@/api");
  return {
    ...actual,
    API_BASE: "",
    getConfig: mockGetConfig,
    updateConfig: mockUpdateConfig,
    getOwners: mockGetOwners,
    savePushSubscription: mockSavePushSubscription,
    deletePushSubscription: mockDeletePushSubscription,
    checkPortfolioHealth: mockCheckPortfolioHealth,
    refreshPrices: mockRefreshPrices,
    getRefreshPricesProgress: mockGetRefreshPricesProgress,
    getMcpTools: mockGetMcpTools,
    getAppUpdateStatus: mockGetAppUpdateStatus,
    getMcpServerStatus: mockGetMcpServerStatus,
    getDataSyncStatus: mockGetDataSyncStatus,
  };
});

import Support from "@/pages/Support";
import en from "@/locales/en/translation.json";
import { setAuthToken, UNAUTHORIZED_EVENT } from "@/api";
import { AuthContext } from "@/AuthContext";
import { MCP_TOOL_SETUP_DOCS_URL } from "@/utils/docsLinks";

async function expandSection(title: string) {
  const heading = await screen.findByRole("heading", { name: title });
  const trigger = within(heading.parentElement as HTMLElement).getByLabelText("Expand");
  await act(async () => {
    await userEvent.click(trigger);
  });
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  setAuthToken(null);
  mockFetch.mockResolvedValue({ ok: true, text: async () => "log entry" });
  vi.stubGlobal("fetch", mockFetch);
  mockGetConfig.mockResolvedValue({
    flag: true,
    theme: "system",
    tabs: {
      group: true,
      owner: true,
      instrument: true,
      trading: true,
      support: true,
      reports: true,
      allocation: false,
      scenario: false,
      market: true,
      rebalance: false,
      pension: true,
    },
  });
  mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
  // Default to a non-local deployment: the update route 404s and the
  // section stays hidden (covered in AppUpdateSection.test.tsx).
  mockGetAppUpdateStatus.mockRejectedValue(Object.assign(new Error("Not Found"), { status: 404 }));
  mockGetMcpServerStatus.mockRejectedValue(Object.assign(new Error("Not Found"), { status: 404 }));
  mockGetDataSyncStatus.mockRejectedValue(Object.assign(new Error("Forbidden"), { status: 403 }));
  mockGetMcpTools.mockResolvedValue({
    tools: [
      { name: "get_portfolio", description: "Portfolio", enabled: true },
      { name: "read_data_file", description: "Read a file", enabled: true },
    ],
    mcp_error: null,
  });
  mockRefreshPrices.mockResolvedValue({ status: "ok", tickers: 0 });
  mockGetRefreshPricesProgress.mockResolvedValue({
    running: false,
    total: 0,
    completed: 0,
    current_ticker: null,
  });
});

afterEach(() => {
  window.history.replaceState(null, "", window.location.pathname);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Support page", () => {
  it("renders app link", async () => {
    render(<Support />, { wrapper: MemoryRouter });
    const link = await screen.findByRole("link", { name: en.app.userLink });
    expect(link).toHaveAttribute("href", "/");
    // Switches to the named app tab rather than replacing this one (#9575).
    expect(link).toHaveAttribute("target", "allotmint-app");
  });

  it("opens the local login override for its direct link", async () => {
    window.history.replaceState(null, "", "#local-login-override");
    render(<Support />, { wrapper: MemoryRouter });

    expect(
      await screen.findByLabelText(en.support.localLogin.label),
    ).toBeVisible();
  });

  it("renders environment heading", async () => {
    render(<Support />, { wrapper: MemoryRouter });
    expect(await screen.findByText(en.support.environment)).toBeInTheDocument();
  });

  it("links to the Data Explorer (issue #6058)", async () => {
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.dataExplorer.title);
    const link = await screen.findByRole("link", {
      name: en.support.dataExplorer.link,
    });
    expect(link).toHaveAttribute("href", "/data-explorer");
  });

  it("shows owner selector", async () => {
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.notifications.title);
    expect(
      await screen.findByLabelText(new RegExp(en.owner.label))
    ).toBeInTheDocument();
  });

  it("defaults the notifications owner to the signed-in user (#10815)", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Leonard", email: "alex@example.com", accounts: [] },
      { owner: "steve", full_name: "Steve Leonard", email: "steve@example.com", accounts: [] },
    ]);
    render(
      <AuthContext.Provider
        value={{
          user: { email: "steve@example.com" },
          setUser: () => {},
          logout: null,
          setLogout: () => {},
          demoReadOnly: false,
          setDemoReadOnly: () => {},
        }}
      >
        <Support />
      </AuthContext.Provider>,
      { wrapper: MemoryRouter },
    );
    await expandSection(en.support.notifications.title);
    const select = (await screen.findByLabelText(
      new RegExp(en.owner.label),
    )) as HTMLSelectElement;
    await within(select).findByRole("option", { name: "Steve Leonard" });
    expect(select.value).toBe("steve");

    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });
    expect(select.value).toBe("alex");
  });

  it("handles owner fetch failure gracefully", async () => {
    mockGetOwners.mockRejectedValueOnce(new Error("fail"));
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.notifications.title);
    const select = await screen.findByLabelText(new RegExp(en.owner.label));
    expect((select as HTMLSelectElement).options.length).toBe(0);
  });

  it("shows swagger link for VITE_API_URL", async () => {
    vi.stubEnv("VITE_API_URL", "http://localhost:6468");
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.environment);
    expect(
      await screen.findByRole("link", { name: "http://localhost:6468" })
    ).toHaveAttribute("href", "http://localhost:6468");
    expect(screen.getByRole("link", { name: "API Console" })).toHaveAttribute(
      "href",
      "http://localhost:6468/api-console"
    );
    vi.unstubAllEnvs();
  });

  it("stringifies fresh config after saving", async () => {
  mockGetConfig.mockResolvedValueOnce({
    flag: true,
    theme: "system",
    tabs: {
      group: true,
      owner: true,
      instrument: true,
      trading: true,
      support: true,
      reports: true,
      allocation: false,
      scenario: false,
      market: true,
      rebalance: false,
      pension: true,
    },
  });
  mockGetConfig.mockResolvedValueOnce({
    flag: false,
    count: 5,
    theme: "dark",
    tabs: {
      group: true,
      owner: true,
      instrument: false,
      trading: true,
      support: true,
      reports: true,
      allocation: false,
      scenario: false,
      market: true,
      rebalance: false,
      pension: true,
    },
  });
    mockUpdateConfig.mockResolvedValue(undefined);

    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);

    const saveButton = await screen.findByRole("button", { name: en.support.config.save });
    await act(async () => {
      await userEvent.click(saveButton);
    });

    await screen.findByDisplayValue("5");

    const flagToggle = screen.getByRole("checkbox", { name: /flag/i });
    expect(flagToggle).not.toBeChecked();
    expect(screen.getByRole("textbox", { name: "count" })).toHaveValue("5");
  });

  it("renders tab toggles and allows toggling", async () => {
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);
    await screen.findByText(en.support.config.tabsEnabled);
    const instrument = await screen.findByRole("checkbox", {
      name: /^instrument$/i,
    });
    const support = screen.getByRole("checkbox", { name: /^support$/i });
    const group = screen.getByRole("checkbox", { name: /^group$/i });
    const owner = screen.getByRole("checkbox", { name: /^owner$/i });
    const allocation = screen.getByRole("checkbox", { name: /^allocation$/i });
    const market = screen.getByRole("checkbox", { name: /^market$/i });
    const rebalance = screen.getByRole("checkbox", { name: /^rebalance$/i });
    const pension = screen.getByRole("checkbox", { name: /^pension$/i });
    const scenario = screen.getByRole("checkbox", { name: /^scenario$/i });
    expect(instrument).toBeChecked();
    expect(support).toBeChecked();
    expect(group).toBeChecked();
    expect(owner).toBeChecked();
    expect(allocation).not.toBeChecked();
    expect(market).toBeChecked();
    expect(rebalance).not.toBeChecked();
    expect(pension).toBeChecked();
    expect(scenario).not.toBeChecked();
    await act(async () => {
      await userEvent.click(instrument);
    });
    await act(async () => {
      await userEvent.click(support);
    });
    expect(instrument).not.toBeChecked();
    expect(support).not.toBeChecked();
  });

  it("persists tab selections after save", async () => {
    mockGetConfig.mockResolvedValueOnce({
      flag: true,
      theme: "system",
      tabs: {
        group: true,
        owner: true,
        instrument: true,
      trading: true,
      support: true,
      reports: true,
      market: true,
        allocation: true,
        rebalance: true,
        pension: true,
      },
    });
    mockGetConfig.mockResolvedValueOnce({
      flag: true,
      theme: "system",
      tabs: {
        group: true,
        owner: true,
        instrument: false,
      trading: true,
      support: true,
      reports: true,
      market: true,
        allocation: true,
        rebalance: true,
        pension: true,
      },
    });
    mockUpdateConfig.mockResolvedValue(undefined);

    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);

    const instrument = await screen.findByRole("checkbox", {
      name: /^instrument$/i,
    });
    expect(instrument).toBeChecked();

    await act(async () => {
      await userEvent.click(instrument);
    });

    const saveButton = await screen.findByRole("button", { name: en.support.config.save });
    await act(async () => {
      await userEvent.click(saveButton);
    });

    expect(
      await screen.findByRole("checkbox", { name: /^instrument$/i })
    ).not.toBeChecked();
  });

  it("saves the dataquality tab toggle and persists it after save", async () => {
    mockGetConfig.mockResolvedValueOnce({
      flag: true,
      theme: "system",
      tabs: {
        group: true,
        owner: true,
        instrument: true,
        trading: true,
        support: true,
        reports: true,
        allocation: true,
        scenario: true,
        market: true,
        rebalance: true,
        pension: true,
        dataquality: false,
      },
    });
    mockGetConfig.mockResolvedValueOnce({
      flag: true,
      theme: "system",
      tabs: {
        group: true,
        owner: true,
        instrument: true,
        trading: true,
        support: true,
        reports: true,
        allocation: true,
        scenario: true,
        market: true,
        rebalance: true,
        pension: true,
        dataquality: true,
      },
    });
    mockUpdateConfig.mockResolvedValue(undefined);

    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);

    const dataquality = await screen.findByRole("checkbox", {
      name: /^dataquality$/i,
    });
    expect(dataquality).not.toBeChecked();

    await act(async () => {
      await userEvent.click(dataquality);
    });
    expect(dataquality).toBeChecked();

    const saveButton = screen.getByRole("button", {
      name: en.support.config.save,
    });
    await act(async () => {
      await userEvent.click(saveButton);
    });

    expect(mockUpdateConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        ui: expect.objectContaining({
          tabs: expect.objectContaining({ dataquality: true }),
        }),
      }),
    );

    expect(
      await screen.findByText(en.support.status.saved),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("checkbox", { name: /^dataquality$/i }),
    ).toBeChecked();
  });

  it("saves only the fields that changed, not the whole resolved config (#7896)", async () => {
    mockGetConfig.mockResolvedValue({
      flag: true,
      count: 5,
      theme: "system",
      data_root: "C:\\Users\\someone\\allotmint-data",
      error_summary: { enabled: true },
      tabs: { group: true, owner: true },
    });
    mockUpdateConfig.mockResolvedValue(undefined);

    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);

    const count = await screen.findByDisplayValue("5");
    await act(async () => {
      await userEvent.clear(count);
      await userEvent.type(count, "7");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: en.support.config.save }));
    });

    // No untouched resolved paths, no "[object Object]", no unchanged tabs.
    expect(mockUpdateConfig).toHaveBeenCalledWith({ count: 7 });
  });

  it("shows object settings read-only instead of as [object Object] (#11623)", async () => {
    mockGetConfig.mockResolvedValue({
      theme: "system",
      trading_agent: { rsi_buy: 25 },
      trend_watch: { min_signals: 3 },
      tabs: { group: true },
    });
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);

    const group = await screen.findByRole("group", { name: "trading_agent" });
    expect(group).toHaveTextContent('"rsi_buy": 25');
    expect(group).toHaveTextContent(en.support.config.readOnlyObject);
    expect(screen.getByRole("group", { name: "trend_watch" })).toHaveTextContent("min_signals");
    expect(screen.queryByRole("textbox", { name: "trading_agent" })).toBeNull();
    expect(screen.queryByDisplayValue("[object Object]")).toBeNull();
  });

  it("keeps text settings as text and reads other inputs as JSON (#11623)", async () => {
    mockGetConfig.mockResolvedValue({
      count: 5,
      repo_name: "abc",
      cleared: "x",
      theme: "system",
      tabs: { group: true },
    });
    mockUpdateConfig.mockResolvedValue(undefined);
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);

    const edits: [string, string][] = [
      ["count", "8"],
      ["repo_name", "123"],
      ["cleared", "null"],
    ];
    for (const [name, text] of edits) {
      const input = await screen.findByRole("textbox", { name });
      await act(async () => {
        await userEvent.clear(input);
        await userEvent.type(input, text);
      });
    }
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: en.support.config.save }));
    });

    expect(mockUpdateConfig).toHaveBeenCalledWith({ count: 8, repo_name: "123", cleared: null });
  });

  it("shows the server's reason next to the rejected setting (#11623)", async () => {
    const reason = "uvicorn_port: must be a whole number from 1 to 65535, got 'abc'";
    mockGetConfig.mockResolvedValue({ uvicorn_port: 5, theme: "system", tabs: { group: true } });
    mockUpdateConfig.mockRejectedValue(
      Object.assign(new Error(reason), { body: { detail: reason, field: "uvicorn_port" } }),
    );
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);

    const input = await screen.findByRole("textbox", { name: "uvicorn_port" });
    await act(async () => {
      await userEvent.clear(input);
      await userEvent.type(input, "abc");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: en.support.config.save }));
    });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(reason);
    expect(input.parentElement).toContainElement(alert);
    expect(screen.getByText(`${en.support.status.error}: ${reason}`)).toBeInTheDocument();
    expect(input).toHaveValue("abc");
  });

  it("does not re-send local_login_email on Save after the override was changed (#7933)", async () => {
    window.history.replaceState(null, "", "#local-login-override");
    mockGetOwners.mockResolvedValue([
      { owner: "alex", email: "alex@example.com", accounts: [] },
      { owner: "steve", email: "steve@example.com", accounts: [] },
    ]);
    mockGetConfig.mockResolvedValue({
      count: 5,
      local_login_email: "alex@example.com",
      theme: "system",
      tabs: { group: true, owner: true },
    });
    mockUpdateConfig.mockResolvedValue(undefined);

    render(<Support />, { wrapper: MemoryRouter });
    const select = (await screen.findByLabelText(
      en.support.localLogin.label,
    )) as HTMLSelectElement;
    await within(select).findByRole("option", { name: /steve@example\.com/ });
    await act(async () => {
      await userEvent.selectOptions(select, "steve@example.com");
    });
    await waitFor(() => expect(select).not.toBeDisabled());
    expect(mockUpdateConfig).toHaveBeenCalledWith({
      auth: { local_login_email: "steve@example.com" },
    });

    await expandSection(en.support.config.title);
    const count = await screen.findByDisplayValue("5");
    await act(async () => {
      await userEvent.clear(count);
      await userEvent.type(count, "7");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: en.support.config.save }));
    });

    // The override saved itself already; Save must not send it again.
    expect(mockUpdateConfig).toHaveBeenLastCalledWith({ count: 7 });
  });

  it("lists MCP tools, all on, and saves a switched-off tool under the mcp section", async () => {
    mockUpdateConfig.mockResolvedValue(undefined);
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);

    expect(await screen.findByRole("heading", { name: en.support.config.mcpTools })).toBeInTheDocument();
    const readFile = await screen.findByLabelText("read_data_file");
    expect(readFile).toBeChecked();
    expect(screen.getByLabelText("get_portfolio")).toBeChecked();

    await act(async () => {
      await userEvent.click(readFile);
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: en.support.config.save }));
    });

    expect(mockUpdateConfig).toHaveBeenCalledWith({
      mcp: { mcp_tools: { get_portfolio: true, read_data_file: false } },
    });
  });

  it("does not send MCP switches when none changed", async () => {
    mockUpdateConfig.mockResolvedValue(undefined);
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);
    await screen.findByLabelText("read_data_file");

    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: en.support.config.save }));
    });

    expect(mockUpdateConfig).toHaveBeenCalledWith({});
  });

  it("edits mcp_github_repo as an ordinary config parameter", async () => {
    mockGetConfig.mockResolvedValue({
      theme: "system",
      mcp_github_repo: "octo/tracker",
      mcp_tools: { read_data_file: false },
      tabs: { group: true },
    });
    mockUpdateConfig.mockResolvedValue(undefined);
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);

    const repo = await screen.findByDisplayValue("octo/tracker");
    await act(async () => {
      await userEvent.clear(repo);
      await userEvent.type(repo, "octo/new-repo");
    });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: en.support.config.save }));
    });

    // The mcp_tools map is never echoed back from the generic form.
    expect(mockUpdateConfig).toHaveBeenCalledWith({ mcp_github_repo: "octo/new-repo" });
  });

  it("groups MCP tools by toolset with a toggle per toolset (#8587)", async () => {
    mockGetMcpTools.mockResolvedValue({
      tools: [
        { name: "create_price_trigger", description: "", enabled: true, toolset: "triggers" },
        { name: "get_portfolio", description: "Portfolio", enabled: true, toolset: "portfolio" },
        { name: "navigate_to_page", description: "Open a page", enabled: true, toolset: null },
      ],
      toolsets: [
        { name: "portfolio", enabled: true },
        { name: "triggers", enabled: false },
      ],
      mcp_error: null,
    });
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);

    const portfolio = await screen.findByRole("group", { name: "portfolio toolset" });
    expect(within(portfolio).getByLabelText("get_portfolio")).toBeEnabled();
    const triggers = screen.getByRole("group", { name: "triggers toolset" });
    expect(within(triggers).getByLabelText("triggers toolset")).not.toBeChecked();
    // A tool keeps its own switch, but cannot be used while its toolset is off.
    const trigger = within(triggers).getByLabelText("create_price_trigger");
    expect(trigger).toBeChecked();
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAccessibleDescription(en.support.config.mcpToolsetOff);
    const other = screen.getByRole("group", { name: en.support.config.mcpOtherTools });
    expect(within(other).getByLabelText("navigate_to_page")).toBeEnabled();
  });

  it("saves a toolset switch together with the tool switches", async () => {
    mockUpdateConfig.mockResolvedValue(undefined);
    mockGetMcpTools.mockResolvedValue({
      tools: [{ name: "get_portfolio", description: "", enabled: true, toolset: "portfolio" }],
      toolsets: [
        { name: "portfolio", enabled: true },
        { name: "web", enabled: true },
      ],
      mcp_error: null,
    });
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);

    await act(async () => {
      await userEvent.click(await screen.findByLabelText("portfolio toolset"));
    });
    expect(screen.getByLabelText("get_portfolio")).toBeDisabled();
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: en.support.config.save }));
    });

    expect(mockUpdateConfig).toHaveBeenCalledWith({
      mcp: {
        mcp_tools: { get_portfolio: true },
        mcp_toolsets: { portfolio: false, web: true },
      },
    });
  });

  it("shows why the MCP tool list is incomplete", async () => {
    mockGetMcpTools.mockResolvedValue({ tools: [], mcp_error: "MCP_SERVER_URL is not set" });
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);

    expect(await screen.findByText("MCP_SERVER_URL is not set")).toBeInTheDocument();
  });

  it("marks an MCP tool the server reports as not configured, keeping its switch", async () => {
    const reason = "Web search is not configured: set ALLOTMINT_MCP_BRAVE_API_KEY to a Brave Search API key.";
    mockGetMcpTools.mockResolvedValue({
      tools: [
        { name: "get_portfolio", description: "Portfolio", enabled: true, not_configured: null },
        { name: "search_web", description: "Search", enabled: true, not_configured: reason },
      ],
      mcp_error: null,
    });
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);

    const searchWeb = await screen.findByLabelText("search_web");
    expect(searchWeb).toBeChecked();
    expect(searchWeb).toHaveAccessibleDescription(
      `${en.support.config.mcpToolNotConfigured}: ${reason} ${en.support.config.mcpToolSetupLink}`,
    );
    const setupLinks = screen.getAllByRole("link", { name: en.support.config.mcpToolSetupLink });
    expect(setupLinks).toHaveLength(1);
    // The anchor itself is checked against the runbook in docsLinks.test.ts.
    expect(setupLinks[0]).toHaveAttribute("href", MCP_TOOL_SETUP_DOCS_URL);
    expect(setupLinks[0]).toHaveAttribute("target", "_blank");
    expect(setupLinks[0]).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByLabelText("get_portfolio")).not.toHaveAccessibleDescription();
    expect(screen.getAllByText(new RegExp(en.support.config.mcpToolNotConfigured))).toHaveLength(1);
    // The note's id comes from the tool name, not its list position.
    expect(searchWeb).toHaveAttribute("aria-describedby", "mcp-tool-status-search_web");
  });

  it("derives a safe note id from MCP tool names with characters invalid in an id", async () => {
    mockGetMcpTools.mockResolvedValue({
      tools: [
        { name: "web search.v2", description: "Search", enabled: true, not_configured: "missing key" },
      ],
      mcp_error: null,
    });
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);

    const tool = await screen.findByLabelText("web search.v2");
    expect(tool).toHaveAttribute("aria-describedby", "mcp-tool-status-web-search-v2");
    expect(tool).toHaveAccessibleDescription(
      `${en.support.config.mcpToolNotConfigured}: missing key ${en.support.config.mcpToolSetupLink}`,
    );
  });

  it("separates switches from other parameters", async () => {
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);
    const switchesHeading = await screen.findByRole("heading", {
      name: en.support.config.otherSwitches,
    });
    const switchesSection = switchesHeading.parentElement as HTMLElement;
    expect(
      within(switchesSection).getByRole("checkbox", { name: /flag/i })
    ).toBeInTheDocument();
    expect(
      within(switchesSection).queryByRole("radio", { name: /dark/i })
    ).toBeNull();

    const paramsHeading = screen.getByRole("heading", {
      name: en.support.config.otherParams,
    });
    const paramsSection = paramsHeading.parentElement as HTMLElement;
    expect(
      within(paramsSection).getByRole("radio", { name: /dark/i })
    ).toBeInTheDocument();
    expect(
      within(paramsSection).queryByRole("checkbox", { name: /flag/i })
    ).toBeNull();
  });

  it("labels each other-parameter input with its own config key", async () => {
    mockGetConfig.mockResolvedValueOnce({
      theme: "system",
      app_env: "local",
      accounts_root: "/data/accounts",
      tabs: {},
    });
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);
    const appEnv = await screen.findByRole("textbox", { name: "app_env" });
    const accountsRoot = screen.getByRole("textbox", { name: "accounts_root" });
    expect(appEnv).not.toBe(accountsRoot);
    expect(appEnv).toHaveValue("local");
    expect(accountsRoot).toHaveValue("/data/accounts");
  });

  it("describes known config keys and leaves unknown ones bare", async () => {
    mockGetConfig.mockResolvedValueOnce({
      theme: "system",
      app_env: "local",
      offline_mode: true,
      not_a_known_key: "x",
      tabs: {},
    });
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);
    const descriptions = en.support.config.descriptions;

    const appEnv = await screen.findByRole("textbox", { name: "app_env" });
    expect(appEnv).toHaveAccessibleDescription(descriptions.app_env);
    expect(
      screen.getByRole("checkbox", { name: "offline_mode" })
    ).toHaveAccessibleDescription(descriptions.offline_mode);
    expect(
      screen.getByRole("radio", { name: "dark" })
    ).toHaveAccessibleDescription(descriptions.theme);

    const unknown = screen.getByRole("textbox", { name: "not_a_known_key" });
    expect(unknown).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByText(/support\.config\.descriptions/)).toBeNull();
  });

  it("allows selecting theme via radio buttons", async () => {
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.config.title);
    const dark = await screen.findByRole("radio", { name: "dark" });
    const light = screen.getByRole("radio", { name: "light" });
    await act(async () => {
      await userEvent.click(light);
    });
    expect(light).toBeChecked();
    await act(async () => {
      await userEvent.click(dark);
    });
    expect(dark).toBeChecked();
  });

  it("runs portfolio health check and shows findings", async () => {
    mockCheckPortfolioHealth.mockResolvedValue({
      findings: [
        { level: "warning", message: "foo", suggestion: "bar" },
      ],
    });
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.health.title);
    const btn = await screen.findByRole("button", {
      name: en.support.health.run,
    });
    await act(async () => {
      await userEvent.click(btn);
    });
    expect(await screen.findByText("foo")).toBeInTheDocument();
    expect(screen.getByText("bar")).toBeInTheDocument();
  });

  it("shows error when health check fails", async () => {
    mockCheckPortfolioHealth.mockRejectedValueOnce(new Error("fail"));
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.health.title);
    const btn = await screen.findByRole("button", {
      name: en.support.health.run,
    });
    await act(async () => {
      await userEvent.click(btn);
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(en.support.health.error);
  });

  it("loads logs and renders them", async () => {
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.logs.title);
    const call = mockFetch.mock.calls.find(([url]) =>
      String(url).endsWith("/logs"),
    );
    expect(call).toBeDefined();
    expect(await screen.findByText("log entry")).toBeInTheDocument();
  });

  it("sends the Authorization header when loading logs (issue #6111)", async () => {
    setAuthToken("test-logs-token");
    try {
      render(<Support />, { wrapper: MemoryRouter });
      await expandSection(en.support.logs.title);
      await screen.findByText("log entry");
      const call = mockFetch.mock.calls.find(([url]) =>
        String(url).endsWith("/logs"),
      );
      expect(call).toBeDefined();
      const headers = call?.[1]?.headers as Headers;
      expect(headers.get("Authorization")).toBe("Bearer test-logs-token");
    } finally {
      setAuthToken(null);
    }
  });

  it("sends the Authorization header with a Telegram message (#11624)", async () => {
    setAuthToken("test-telegram-token");
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ status: "ok" }) });
    try {
      render(<Support />, { wrapper: MemoryRouter });
      await expandSection(en.support.telegramMessage);
      const section = screen.getByRole("heading", { name: en.support.telegramMessage })
        .closest("section, div")?.parentElement as HTMLElement;
      await userEvent.type(within(section).getByRole("textbox"), "hello");
      await userEvent.click(within(section).getByRole("button", { name: en.support.send }));
      expect(await screen.findByText(en.support.status.sent)).toBeInTheDocument();
      const call = mockFetch.mock.calls.find(([url]) =>
        String(url).endsWith("/support/telegram"),
      );
      const headers = call?.[1]?.headers as Headers;
      expect(headers.get("Authorization")).toBe("Bearer test-telegram-token");
    } finally {
      setAuthToken(null);
    }
  });

  it("shows error message when logs fetch fails", async () => {
    mockFetch.mockRejectedValueOnce(new Error("fail"));
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.logs.title);
    expect(await screen.findByText(en.support.logs.error)).toBeInTheDocument();
    expect(screen.getByText(en.support.logs.empty)).toBeInTheDocument();
  });

  it("surfaces a 401 on the logs endpoint as an error state, not silently (issue #6111)", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      json: () => Promise.resolve({ detail: "Session expired" }),
    });
    const handler = vi.fn();
    window.addEventListener(UNAUTHORIZED_EVENT, handler);
    try {
      render(<Support />, { wrapper: MemoryRouter });
      await expandSection(en.support.logs.title);
      expect(await screen.findByText(en.support.logs.error)).toBeInTheDocument();
      expect(screen.getByText(en.support.logs.empty)).toBeInTheDocument();
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(UNAUTHORIZED_EVENT, handler);
    }
  });

  it("shows incremental progress while refreshing prices, not just a static label (#8015)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    let resolveRefresh: (v: { status: string; tickers: number }) => void;
    mockRefreshPrices.mockReturnValue(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      }),
    );
    mockGetRefreshPricesProgress.mockResolvedValue({
      running: true,
      total: 47,
      completed: 12,
      current_ticker: "AAPL.L",
    });

    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.priceRefresh);

    const btn = await screen.findByRole("button", { name: en.app.refreshPrices });
    await act(async () => {
      await userEvent.click(btn);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    expect(
      await screen.findByRole("button", {
        name: "Refreshing… (12/47)",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("Fetching AAPL.L…")).toBeInTheDocument();

    // Live progress on every poll never trips the #8055 fallback message.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400 * 5);
    });
    expect(screen.queryByText(en.app.refreshingDetailUnavailable)).not.toBeInTheDocument();

    await act(async () => {
      resolveRefresh!({ status: "ok", tickers: 47 });
      await Promise.resolve();
    });

    expect(
      await screen.findByRole("button", { name: en.app.refreshPrices }),
    ).toBeInTheDocument();
  });

  it("clears the fetch cache after a successful price refresh (#7679)", async () => {
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.priceRefresh);

    const btn = await screen.findByRole("button", { name: en.app.refreshPrices });
    expect(mockClearFetchCache).not.toHaveBeenCalled();
    await act(async () => {
      await userEvent.click(btn);
    });

    expect(
      await screen.findByRole("button", { name: en.app.refreshPrices }),
    ).toBeInTheDocument();
    expect(mockRefreshPrices).toHaveBeenCalledTimes(1);
    expect(mockClearFetchCache).toHaveBeenCalledTimes(1);
  });

  it("keeps the fetch cache when the price refresh fails", async () => {
    mockRefreshPrices.mockRejectedValue(new Error("refresh failed"));
    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.priceRefresh);

    const btn = await screen.findByRole("button", { name: en.app.refreshPrices });
    await act(async () => {
      await userEvent.click(btn);
    });

    expect(await screen.findByText(/refresh failed/)).toBeInTheDocument();
    expect(mockClearFetchCache).not.toHaveBeenCalled();
  });

  it("falls back to the static refreshing label when progress polling fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    let resolveRefresh: (v: { status: string; tickers: number }) => void;
    mockRefreshPrices.mockReturnValue(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      }),
    );
    mockGetRefreshPricesProgress.mockRejectedValue(new Error("network error"));

    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.priceRefresh);

    const btn = await screen.findByRole("button", { name: en.app.refreshPrices });
    await act(async () => {
      await userEvent.click(btn);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    expect(
      await screen.findByRole("button", { name: en.app.refreshing }),
    ).toBeInTheDocument();

    await act(async () => {
      resolveRefresh!({ status: "ok", tickers: 0 });
      await Promise.resolve();
    });

    expect(
      await screen.findByRole("button", { name: en.app.refreshPrices }),
    ).toBeInTheDocument();
  });

  it("says progress detail is unavailable when polls land on an idle instance (#8055)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    let resolveRefresh: (v: { status: string; tickers: number }) => void;
    mockRefreshPrices.mockReturnValue(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      }),
    );
    // The refresh runs on one Lambda instance; the polls hit another whose
    // independent in-memory tracker is still at its idle default.
    const idle = { running: false, total: 0, completed: 0, current_ticker: null };
    mockGetRefreshPricesProgress.mockResolvedValue(idle);

    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.priceRefresh);

    const btn = await screen.findByRole("button", { name: en.app.refreshPrices });
    await act(async () => {
      await userEvent.click(btn);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400 * 4);
    });
    expect(screen.queryByText(en.app.refreshingDetailUnavailable)).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(screen.getByText(en.app.refreshingDetailUnavailable)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: en.app.refreshing })).toBeInTheDocument();

    // A later poll reaching the busy instance switches back to real progress.
    mockGetRefreshPricesProgress.mockResolvedValue({
      running: true,
      total: 10,
      completed: 3,
      current_ticker: "VOD.L",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(
      await screen.findByRole("button", { name: "Refreshing… (3/10)" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(en.app.refreshingDetailUnavailable)).not.toBeInTheDocument();

    await act(async () => {
      resolveRefresh!({ status: "ok", tickers: 10 });
      await Promise.resolve();
    });

    expect(
      await screen.findByRole("button", { name: en.app.refreshPrices }),
    ).toBeInTheDocument();
    expect(screen.queryByText(en.app.refreshingDetailUnavailable)).not.toBeInTheDocument();
  });

  it("flags last known progress as stale when later polls hit an idle instance", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    mockRefreshPrices.mockReturnValue(new Promise(() => {})); // never resolves
    const idle = { running: false, total: 0, completed: 0, current_ticker: null };
    mockGetRefreshPricesProgress
      .mockResolvedValueOnce(idle)
      .mockResolvedValueOnce(idle)
      .mockResolvedValueOnce(idle)
      .mockResolvedValueOnce(idle)
      .mockResolvedValueOnce({
        running: true,
        total: 10,
        completed: 4,
        current_ticker: "VOD.L",
      })
      .mockResolvedValue(idle);

    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.priceRefresh);

    const btn = await screen.findByRole("button", { name: en.app.refreshPrices });
    await act(async () => {
      await userEvent.click(btn);
    });

    // 4 empty polls then 1 good poll: the good poll resets the empty count,
    // so 4 further empty polls are not yet enough to flag it as stale.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400 * 9);
    });
    expect(screen.getByRole("button", { name: "Refreshing… (4/10)" })).toBeInTheDocument();
    expect(screen.queryByText(en.app.refreshingDetailUnavailable)).not.toBeInTheDocument();

    // The 5th empty poll since the good one flags the frozen count.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(screen.getByRole("button", { name: "Refreshing… (4/10)" })).toBeInTheDocument();
    expect(screen.getByText(en.app.refreshingDetailUnavailable)).toBeInTheDocument();
  });

  it("treats repeated poll failures as progress detail unavailable, until the refresh ends", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    let resolveRefresh: (v: { status: string; tickers: number }) => void;
    mockRefreshPrices.mockReturnValue(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      }),
    );
    mockGetRefreshPricesProgress.mockRejectedValue(new Error("network error"));

    render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.priceRefresh);

    const btn = await screen.findByRole("button", { name: en.app.refreshPrices });
    await act(async () => {
      await userEvent.click(btn);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400 * 5);
    });
    expect(screen.getByText(en.app.refreshingDetailUnavailable)).toBeInTheDocument();

    await act(async () => {
      resolveRefresh!({ status: "ok", tickers: 0 });
      await Promise.resolve();
    });

    expect(
      await screen.findByRole("button", { name: en.app.refreshPrices }),
    ).toBeInTheDocument();
    expect(screen.queryByText(en.app.refreshingDetailUnavailable)).not.toBeInTheDocument();
  });

  it("stops polling for progress once the component unmounts mid-refresh", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    mockRefreshPrices.mockReturnValue(new Promise(() => {})); // never resolves
    mockGetRefreshPricesProgress.mockResolvedValue({
      running: true,
      total: 10,
      completed: 1,
      current_ticker: "AAPL.L",
    });

    const { unmount } = render(<Support />, { wrapper: MemoryRouter });
    await expandSection(en.support.priceRefresh);

    const btn = await screen.findByRole("button", { name: en.app.refreshPrices });
    await act(async () => {
      await userEvent.click(btn);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    const callsBeforeUnmount = mockGetRefreshPricesProgress.mock.calls.length;
    expect(callsBeforeUnmount).toBeGreaterThan(0);

    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(mockGetRefreshPricesProgress.mock.calls.length).toBe(callsBeforeUnmount);
  });
});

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
const mockRestartMcpServer = vi.hoisted(() => vi.fn());
const mockClearFetchCache = vi.hoisted(() => vi.fn());
const mockGetConfigSources = vi.hoisted(() => vi.fn());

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
    restartMcpServer: mockRestartMcpServer,
    getConfigSources: mockGetConfigSources,
  };
});

import Support from "@/pages/Support";
import en from "@/locales/en/translation.json";
import { setAuthToken, UNAUTHORIZED_EVENT } from "@/api";
import { AuthContext } from "@/AuthContext";

function renderSupport(search = "") {
  return render(
    <MemoryRouter initialEntries={[`/support${search}`]}>
      <Support />
    </MemoryRouter>,
  );
}

const DIAGNOSTICS = "?view=diagnostics";
const NOTIFICATIONS = "?view=settings&group=notifications";

async function openNotificationSettings() {
  await userEvent.click(
    await screen.findByRole("button", { name: en.support.settings.views.settings }),
  );
  await userEvent.selectOptions(
    await screen.findByLabelText(en.support.settings.groupSelect),
    "notifications",
  );
}

async function expandSection(title: string) {
  // The heading's own button opens the section, named after it (#11625).
  const trigger = await screen.findByRole("button", { name: title, expanded: false });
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
  mockGetConfigSources.mockResolvedValue({ overridden: {}, env_only: {} });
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
    renderSupport();
    const link = await screen.findByRole("link", { name: en.app.userLink });
    expect(link).toHaveAttribute("href", "/");
    // Switches to the named app tab rather than replacing this one (#9575).
    expect(link).toHaveAttribute("target", "allotmint-app");
  });

  it("opens the local login override for its direct link", async () => {
    window.history.replaceState(null, "", "#local-login-override");
    renderSupport();

    expect(
      await screen.findByLabelText(en.support.localLogin.label),
    ).toBeVisible();
  });

  it("renders environment heading", async () => {
    renderSupport(DIAGNOSTICS);
    expect(await screen.findByText(en.support.environment)).toBeInTheDocument();
  });

  it("links to the Data Explorer (issue #6058)", async () => {
    renderSupport();
    await expandSection(en.support.dataExplorer.title);
    const link = await screen.findByRole("link", {
      name: en.support.dataExplorer.link,
    });
    expect(link).toHaveAttribute("href", "/data-explorer");
  });

  it("shows owner selector", async () => {
    renderSupport(NOTIFICATIONS);
    await expandSection(en.support.settings.pushTitle);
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
    await openNotificationSettings();
    await expandSection(en.support.settings.pushTitle);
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
    renderSupport(NOTIFICATIONS);
    await expandSection(en.support.settings.pushTitle);
    const select = await screen.findByLabelText(new RegExp(en.owner.label));
    expect((select as HTMLSelectElement).options.length).toBe(0);
  });

  it("wraps long build values instead of widening the page (#11625)", async () => {
    const long = "x".repeat(300);
    vi.stubEnv("VITE_LONG_VALUE", long);
    try {
      renderSupport(DIAGNOSTICS);
      await expandSection(en.support.environment);
      const cell = await screen.findByText(long);
      expect(cell).toHaveClass("break-all");
      expect(cell.closest("table")).toHaveClass("table-fixed");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("shows swagger link for VITE_API_URL", async () => {
    vi.stubEnv("VITE_API_URL", "http://localhost:6468");
    renderSupport(DIAGNOSTICS);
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

  it("runs portfolio health check and shows findings", async () => {
    mockCheckPortfolioHealth.mockResolvedValue({
      findings: [
        { level: "warning", message: "foo", suggestion: "bar" },
      ],
    });
    renderSupport();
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
    renderSupport();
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
    renderSupport(DIAGNOSTICS);
    const call = mockFetch.mock.calls.find(([url]) =>
      String(url).endsWith("/logs"),
    );
    expect(call).toBeDefined();
    expect(await screen.findByText("log entry")).toBeInTheDocument();
  });

  it("filters logs by text and level, and copies the lines shown (#11625)", async () => {
    const lines = [
      "2026-12-06 10:00:00,000 - backend.app - INFO - started",
      "2026-12-06 10:00:01,000 - backend.prices - WARNING - stale price",
      "2026-12-06 10:00:02,000 - backend.routes - ERROR - request failed",
    ];
    mockFetch.mockResolvedValue({ ok: true, text: async () => lines.join("\n") });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderSupport(DIAGNOSTICS);
    const output = await screen.findByLabelText(en.support.logs.title, { selector: "pre" });
    await waitFor(() => expect(output).toHaveTextContent("started"));

    await userEvent.selectOptions(screen.getByLabelText(en.support.logs.level), "WARNING");
    expect(output).not.toHaveTextContent("started");
    expect(output).toHaveTextContent("stale price");
    expect(output).toHaveTextContent("request failed");

    await userEvent.type(screen.getByRole("searchbox", { name: en.support.logs.filter }), "routes");
    expect(output).toHaveTextContent("request failed");
    expect(output).not.toHaveTextContent("stale price");

    await userEvent.click(screen.getByRole("button", { name: en.support.logs.copy }));
    expect(writeText).toHaveBeenCalledWith(lines[2]);
    expect(await screen.findByText(en.support.logs.copied)).toHaveAttribute("role", "status");

    await userEvent.type(screen.getByRole("searchbox", { name: en.support.logs.filter }), "zzz");
    expect(output).toHaveTextContent(en.support.logs.noMatches);
    expect(screen.getByRole("button", { name: en.support.logs.copy })).toBeDisabled();
  });

  it("says the copy failed where the clipboard is unavailable", async () => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    renderSupport(DIAGNOSTICS);
    await screen.findByText("log entry");
    await userEvent.click(screen.getByRole("button", { name: en.support.logs.copy }));
    expect(await screen.findByText(en.support.logs.copyFailed)).toHaveAttribute("role", "status");
  });

  it("sends the Authorization header when loading logs (issue #6111)", async () => {
    setAuthToken("test-logs-token");
    try {
      renderSupport(DIAGNOSTICS);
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
      renderSupport(NOTIFICATIONS);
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

  it("says why a Telegram test was not sent, keeping the message (#11625)", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ status: "not_sent", reason: "not_configured" }),
    });
    renderSupport(NOTIFICATIONS);
    await expandSection(en.support.telegramMessage);
    const box = screen.getByRole("textbox", { name: en.support.settings.telegramLabel });
    await userEvent.type(box, "hello");
    await userEvent.click(screen.getByRole("button", { name: en.support.send }));
    const status = await screen.findByText(
      en.support.settings.telegramNotSent.replace(
        "{{reason}}",
        en.support.settings.telegramReasons.not_configured,
      ),
    );
    expect(status).toHaveAttribute("role", "status");
    expect(screen.queryByText(en.support.status.sent)).toBeNull();
    expect(box).toHaveValue("hello");
  });

  it("shows error message when logs fetch fails", async () => {
    mockFetch.mockRejectedValueOnce(new Error("fail"));
    renderSupport(DIAGNOSTICS);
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
      renderSupport(DIAGNOSTICS);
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

    renderSupport();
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
    renderSupport();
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
    renderSupport();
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

    renderSupport();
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

    renderSupport();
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

    renderSupport();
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

    renderSupport();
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

    const { unmount } = renderSupport();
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

  it("does not fetch logs or list MCP tools until their view is opened (#11625)", async () => {
    renderSupport();
    await screen.findByRole("heading", { name: en.support.priceRefresh });
    await waitFor(() => expect(mockGetConfig).toHaveBeenCalled());
    expect(mockFetch.mock.calls.some(([url]) => String(url).endsWith("/logs"))).toBe(false);
    expect(mockGetMcpTools).not.toHaveBeenCalled();
    expect(mockGetMcpServerStatus).not.toHaveBeenCalled();
  });

  it("asks about the MCP server only on request (#11625)", async () => {
    renderSupport();
    await userEvent.click(
      await screen.findByRole("button", { name: en.support.settings.mcpCheck }),
    );
    expect(mockGetMcpServerStatus).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(en.support.settings.mcpUnavailable)).toBeInTheDocument();
  });

  it("re-lists MCP tools after the server is restarted (#11625)", async () => {
    mockGetMcpServerStatus.mockResolvedValue({
      can_restart: true,
      port: 8001,
      running: true,
      code_changed: false,
      code_changes: [],
    });
    mockRestartMcpServer.mockResolvedValue({
      restarted: true,
      pid: 1,
      tool_count: 2,
      log_lines: [],
    });
    renderSupport("?view=settings&group=chat");
    await screen.findByLabelText("get_portfolio");
    const open = (view: "status" | "settings") =>
      userEvent.click(screen.getByRole("button", { name: en.support.settings.views[view] }));
    await open("status");
    await userEvent.click(screen.getByRole("button", { name: en.support.settings.mcpCheck }));
    await userEvent.click(
      await screen.findByRole("button", { name: en.support.mcpServer.restart }),
    );
    await userEvent.click(screen.getByRole("button", { name: en.support.mcpServer.confirm }));
    await waitFor(() => expect(mockGetMcpTools).toHaveBeenCalledTimes(2));
  });
});

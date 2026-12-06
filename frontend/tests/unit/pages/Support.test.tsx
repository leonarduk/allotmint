import { render, screen, within, act, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockGetConfig = vi.hoisted(() => vi.fn());
const mockUpdateConfig = vi.hoisted(() => vi.fn());
const mockGetOwners = vi.hoisted(() => vi.fn());
const mockSavePushSubscription = vi.hoisted(() => vi.fn());
const mockDeletePushSubscription = vi.hoisted(() => vi.fn());
const mockFetch = vi.hoisted(() => vi.fn());
const mockGetMcpTools = vi.hoisted(() => vi.fn());
const mockGetAppUpdateStatus = vi.hoisted(() => vi.fn());
const mockGetMcpServerStatus = vi.hoisted(() => vi.fn());
const mockGetDataSyncStatus = vi.hoisted(() => vi.fn());
const mockRestartMcpServer = vi.hoisted(() => vi.fn());
const mockGetConfigSources = vi.hoisted(() => vi.fn());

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

function renderSupport(search = "") {
  return render(
    <MemoryRouter initialEntries={[`/support${search}`]}>
      <Support />
    </MemoryRouter>,
  );
}

const DIAGNOSTICS = "?view=diagnostics";
const NOTIFICATIONS = "?view=settings&group=notifications";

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

  it("renders the build info heading", async () => {
    renderSupport(DIAGNOSTICS);
    expect(await screen.findByText(en.support.buildInfo)).toBeInTheDocument();
  });

  it("keeps only status tools on Status, linking where the moved cards went (#11625)", async () => {
    renderSupport();
    const related = await screen.findByRole("navigation", {
      name: en.support.settings.relatedPages,
    });
    expect(within(related).getByRole("link", { name: en.app.modes.bots })).toHaveAttribute("href", "/bots");
    expect(within(related).getByText(en.support.settings.relatedHints.bots)).toBeInTheDocument();
    expect(
      within(related).getByRole("link", { name: en.app.modes.dataquality }),
    ).toHaveAttribute("href", "/data-quality");
    expect(within(related).getByText(en.support.settings.relatedHints.dataquality)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: en.support.priceRefresh })).toBeNull();
    expect(screen.queryByRole("heading", { name: en.support.health.title })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Data Explorer" })).toBeNull();
  });

  it("has no push-notification card with an owner selector (#11625)", async () => {
    renderSupport(NOTIFICATIONS);
    expect(
      await screen.findByRole("heading", { name: en.support.settings.telegramTest }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(new RegExp(en.owner.label))).toBeNull();
    expect(mockGetOwners).not.toHaveBeenCalled();
  });

  it("wraps long build values instead of widening the page (#11625)", async () => {
    const long = "x".repeat(300);
    vi.stubEnv("VITE_LONG_VALUE", long);
    try {
      renderSupport(DIAGNOSTICS);
      await expandSection(en.support.buildInfo);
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
    await expandSection(en.support.buildInfo);
    expect(
      await screen.findByRole("link", { name: "http://localhost:6468" })
    ).toHaveAttribute("href", "http://localhost:6468");
    expect(screen.getByRole("link", { name: "API Console" })).toHaveAttribute(
      "href",
      "http://localhost:6468/api-console"
    );
    vi.unstubAllEnvs();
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
      await expandSection(en.support.settings.telegramTest);
      const section = screen.getByRole("heading", { name: en.support.settings.telegramTest })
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
    await expandSection(en.support.settings.telegramTest);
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

  it("does not fetch logs or list MCP tools until their view is opened (#11625)", async () => {
    renderSupport();
    await screen.findByRole("navigation", { name: en.support.settings.relatedPages });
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

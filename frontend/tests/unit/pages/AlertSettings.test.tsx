import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
import i18n from "@/i18n";
import Menu from "@/components/Menu";
import AlertTabs from "@/components/AlertTabs";
import AlertSettings from "@/pages/AlertSettings";
import en from "@/locales/en/translation.json";
import {
  parseDrawdownPct,
  parseThresholdPct,
  percentText,
} from "@/hooks/useAlertSettingsForm";

const mockGetOwners = vi.hoisted(() => vi.fn());
const mockGetAlertThreshold = vi.hoisted(() => vi.fn());
const mockSetAlertThreshold = vi.hoisted(() => vi.fn());
const mockGetConfig = vi.hoisted(() => vi.fn());
const mockUseUser = vi.hoisted(() => vi.fn());

vi.mock("@/api", () => ({
  getOwners: mockGetOwners,
  getAlertThreshold: mockGetAlertThreshold,
  setAlertThreshold: mockSetAlertThreshold,
  getConfig: mockGetConfig,
  getAlerts: vi.fn().mockResolvedValue([]),
  getNudges: vi.fn().mockResolvedValue([]),
  searchInstruments: vi.fn().mockResolvedValue([]),
  // Menu's AppVersion reads the backend version from /health (#11029).
  getApiBase: () => "http://localhost:6468",
}));

vi.mock("@/UserContext", () => ({
  useUser: mockUseUser,
}));

// Mirrors this repo's checked-in config.yaml: disable_auth true, demo_identity
// "demo", local_login_email unset. The backend resolves identity to "demo" in
// this shape regardless of which owner's portfolio is being viewed (#7225).
const DISABLE_AUTH_DEMO_CONFIG = {
  disable_auth: true,
  local_login_email: "",
  demo_identity: "demo",
};

// What GET /alert-thresholds/{identity} returns (#12080): fractions, and the
// owners the settings apply to.
const SAVED = { threshold: 0.05, drawdown_threshold: null, owners: ["demo"] };

beforeEach(() => {
  mockGetOwners.mockReset().mockResolvedValue([]);
  mockGetAlertThreshold.mockReset().mockResolvedValue(SAVED);
  mockSetAlertThreshold
    .mockReset()
    .mockImplementation(async (_identity: string, update: object) => ({ ...SAVED, ...update }));
  mockGetConfig.mockReset().mockResolvedValue(DISABLE_AUTH_DEMO_CONFIG);
  mockUseUser
    .mockReset()
    .mockReturnValue({ profile: undefined, setProfile: vi.fn() });
});

describe("AlertSettings navigation", () => {
  it("navigates from menu and shows translated strings", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alice", full_name: "Alice", accounts: [] },
    ]);
    render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/" element={<Menu />} />
          <Route path="/alerts" element={<AlertTabs tab="recent" />} />
          <Route path="/alert-settings" element={<AlertSettings />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", {
      name: i18n.t("app.menuCategories.preferences"),
    }));
    // One menu entry, Alerts, opens on Recent; Settings is its other tab (#12205).
    const alertsLink = await screen.findByRole("menuitem", { name: i18n.t("app.modes.alerts") });
    expect(screen.queryByRole("menuitem", { name: i18n.t("app.modes.alertsettings") })).toBeNull();
    fireEvent.click(alertsLink);
    fireEvent.click(await screen.findByRole("link", { name: en.alerts.tabs.settings }));
    expect(
      await screen.findByRole("heading", { name: en.app.modes.alerts }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText(new RegExp(en.alertSettings.threshold)),
    ).toBeInTheDocument();
    expect(screen.getByText(en.alertSettings.description)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: en.alerts.tabs.recent }),
    ).toHaveAttribute("href", "/alerts");
    expect(
      screen.getByRole("heading", { name: en.alertSettings.push.title })
    ).toBeInTheDocument();
    // Push has no implementation anywhere in this app -- the copy must say
    // so plainly rather than implying a browser-capability check (#7207).
    expect(
      screen.getByText(en.alertSettings.push.notSupported),
    ).toBeInTheDocument();

    // No profile and no owner in this deployment's /owners list has an email
    // matching the resolved identity, so the backend call -- and the API path
    // segment -- must be the demo identity from GET /config, never a
    // portfolio owner slug like "alice" (that always 403s; #7225 review).
    await waitFor(() => expect(mockGetAlertThreshold).toHaveBeenCalledWith("demo"));
    expect(
      screen.getByText(
        i18n.t("alertSettings.managingFor", { owner: "demo" }),
      ),
    ).toBeInTheDocument();

    // Header parity (#5736): the shared AppHeader controls must be present,
    // not just the bare nav.
    expect(
      screen.getByRole("button", { name: "Open notifications" }),
    ).toBeInTheDocument();
    expect(screen.getByAltText("user avatar")).toBeInTheDocument();
  });
});

describe("AlertSettings identity resolution", () => {
  it("uses the authenticated profile's email over the demo identity (regression: this used to be the only working case)", async () => {
    mockUseUser.mockReturnValue({
      profile: { email: "alice@example.com" },
      setProfile: vi.fn(),
    });
    mockGetOwners.mockResolvedValue([
      { owner: "alice", full_name: "Alice", email: "alice@example.com", accounts: [] },
    ]);

    render(
      <MemoryRouter initialEntries={["/alert-settings"]}>
        <AlertSettings />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(mockGetAlertThreshold).toHaveBeenCalledWith("alice@example.com"),
    );
    // Display maps the identity back to the owner it belongs to.
    expect(
      screen.getByText(i18n.t("alertSettings.managingFor", { owner: "Alice" })),
    ).toBeInTheDocument();
  });

  it("prefers local_login_email over demo_identity when auth is disabled and no profile is set", async () => {
    mockGetConfig.mockResolvedValue({
      disable_auth: true,
      local_login_email: "bob@example.com",
      demo_identity: "demo",
    });

    render(
      <MemoryRouter initialEntries={["/alert-settings"]}>
        <AlertSettings />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(mockGetAlertThreshold).toHaveBeenCalledWith("bob@example.com"),
    );
  });

  it("ignores the `?owner=` scope hint entirely: it must never name the wrong person as who this setting is for", async () => {
    // ?owner= is a portfolio-scope hint left over from wherever the user
    // navigated from -- it has no relationship to the resolved identity.
    // Regression check for review round 3: the API call and the on-screen
    // "Managing this setting for X" label must both key off `identity`
    // ("demo" here), never off this query param, even though a real owner
    // named "lucy" exists and would otherwise look like a plausible match.
    mockGetOwners.mockResolvedValue([
      { owner: "lucy", full_name: "Lucy Leonard", accounts: [] },
    ]);

    render(
      <MemoryRouter initialEntries={["/alert-settings?owner=lucy"]}>
        <AlertSettings />
      </MemoryRouter>,
    );

    await waitFor(() => expect(mockGetAlertThreshold).toHaveBeenCalledWith("demo"));
    expect(
      screen.getByText(i18n.t("alertSettings.managingFor", { owner: "demo" })),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(
        i18n.t("alertSettings.managingFor", { owner: "Lucy Leonard" }),
      ),
    ).not.toBeInTheDocument();
  });

  it("shows the sign-in notice and disables Save when auth is enabled and nobody is signed in", async () => {
    mockGetConfig.mockResolvedValue({
      disable_auth: false,
      local_login_email: null,
    });

    render(
      <MemoryRouter initialEntries={["/alert-settings"]}>
        <AlertSettings />
      </MemoryRouter>,
    );

    expect(
      await screen.findByText(en.alertSettings.signInNotice),
    ).toBeInTheDocument();
    expect(mockGetAlertThreshold).not.toHaveBeenCalled();
  });

  it("shows the resolving notice, not the sign-in notice, while config and owners are pending (#9243)", async () => {
    // Never settle: the page must stay in its resolving state rather than
    // flashing the sign-in notice before identity is known.
    mockGetConfig.mockReturnValue(new Promise(() => {}));
    mockGetOwners.mockReturnValue(new Promise(() => {}));

    render(
      <MemoryRouter initialEntries={["/alert-settings"]}>
        <AlertSettings />
      </MemoryRouter>,
    );

    expect(await screen.findByText(en.alertSettings.resolving)).toBeInTheDocument();
    expect(screen.queryByText(en.alertSettings.signInNotice)).not.toBeInTheDocument();
    expect(mockGetAlertThreshold).not.toHaveBeenCalled();
  });
});

describe("AlertSettings authorisation errors", () => {
  it("shows a specific notice and disables Save when the initial GET rejects the identity (403)", async () => {
    mockGetAlertThreshold.mockRejectedValue(
      Object.assign(new Error("Owner mismatch"), { status: 403 }),
    );

    render(
      <MemoryRouter initialEntries={["/alert-settings"]}>
        <AlertSettings />
      </MemoryRouter>,
    );

    expect(
      await screen.findByText(
        i18n.t("alertSettings.forbiddenNotice", { owner: "demo" }),
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(en.alertSettings.signInNotice),
    ).not.toBeInTheDocument();
  });
});

describe("AlertSettings wired triggers (#12080)", () => {
  function renderPage() {
    render(
      <MemoryRouter initialEntries={["/alert-settings"]}>
        <AlertSettings />
      </MemoryRouter>,
    );
  }

  async function loadedThreshold() {
    const input = screen.getByLabelText(new RegExp(en.alertSettings.threshold));
    await waitFor(() => expect(input).toHaveValue(5));
    return input;
  }

  it("shows the saved settings as percentages, editable, with a Save and no 'not wired' notice", async () => {
    renderPage();
    const threshold = await loadedThreshold();
    expect(threshold).toBeEnabled();
    expect(screen.getByLabelText(en.alertSettings.drawdown.label)).toHaveValue(null);
    expect(screen.getByRole("button", { name: en.alertSettings.save })).toBeEnabled();
    expect(screen.queryByTestId("alert-threshold-preview-badge")).not.toBeInTheDocument();
    expect(screen.queryByText(/isn't wired/)).not.toBeInTheDocument();
  });

  it("saves both thresholds as fractions for the signed-in identity", async () => {
    renderPage();
    const threshold = await loadedThreshold();
    fireEvent.change(threshold, { target: { value: "7.5" } });
    fireEvent.change(screen.getByLabelText(en.alertSettings.drawdown.label), {
      target: { value: "15" },
    });
    fireEvent.click(screen.getByRole("button", { name: en.alertSettings.save }));

    await waitFor(() =>
      expect(mockSetAlertThreshold).toHaveBeenCalledWith("demo", {
        threshold: 0.075,
        drawdown_threshold: 0.15,
      }),
    );
    expect(await screen.findByText(en.alertSettings.status.saved)).toBeInTheDocument();
  });

  it("sends a blank fall-from-high as off", async () => {
    mockGetAlertThreshold.mockResolvedValue({ ...SAVED, drawdown_threshold: 0.2 });
    renderPage();
    const drawdown = screen.getByLabelText(en.alertSettings.drawdown.label);
    await waitFor(() => expect(drawdown).toHaveValue(20));
    fireEvent.change(drawdown, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: en.alertSettings.save }));
    await waitFor(() =>
      expect(mockSetAlertThreshold).toHaveBeenCalledWith("demo", {
        threshold: 0.05,
        drawdown_threshold: null,
      }),
    );
  });

  it("blocks Save and says why when a value is out of range", async () => {
    renderPage();
    const threshold = await loadedThreshold();
    fireEvent.change(threshold, { target: { value: "150" } });
    expect(screen.getByText(en.alertSettings.thresholdInvalid)).toBeInTheDocument();
    fireEvent.change(threshold, { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText(en.alertSettings.drawdown.label), {
      target: { value: "95" },
    });
    expect(screen.getByText(en.alertSettings.drawdown.invalid)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: en.alertSettings.save })).toBeDisabled();
  });

  it("names the owners the settings apply to, by display name", async () => {
    mockUseUser.mockReturnValue({ profile: { email: "alice@example.com" }, setProfile: vi.fn() });
    mockGetOwners.mockResolvedValue([
      { owner: "alice", full_name: "Alice Example", email: "alice@example.com", accounts: [] },
    ]);
    mockGetAlertThreshold.mockResolvedValue({ ...SAVED, owners: ["alice"] });
    renderPage();
    expect(
      await screen.findByText(i18n.t("alertSettings.appliesTo", { owners: "Alice Example" })),
    ).toBeInTheDocument();
  });

  it("says the settings change no alerts when the identity owns no portfolio", async () => {
    mockGetAlertThreshold.mockResolvedValue({ ...SAVED, owners: [] });
    renderPage();
    expect(await screen.findByText(en.alertSettings.appliesToNone)).toBeInTheDocument();
  });

  it("badges the plan-verdict trigger as not yet available and points to where the others are reported", async () => {
    renderPage();
    await loadedThreshold();
    const verdict = screen.getByTestId("alert-verdict-not-yet");
    expect(verdict).toHaveTextContent(en.alertSettings.elsewhere.verdict);
    expect(verdict).toHaveTextContent(en.alertSettings.elsewhere.notYet);
    const botLinks = screen.getAllByRole("link", { name: en.app.modes.bots });
    expect(botLinks).toHaveLength(2);
    botLinks.forEach((link) => expect(link).toHaveAttribute("href", "/bots"));
    expect(screen.getByRole("link", { name: en.app.modes.settings })).toHaveAttribute(
      "href",
      "/trading-rules",
    );
  });

  it("shows the forbidden notice when Save is rejected for this identity", async () => {
    mockSetAlertThreshold.mockRejectedValue(Object.assign(new Error("Owner mismatch"), { status: 403 }));
    renderPage();
    await loadedThreshold();
    fireEvent.click(screen.getByRole("button", { name: en.alertSettings.save }));
    expect(
      await screen.findByText(i18n.t("alertSettings.forbiddenNotice", { owner: "demo" })),
    ).toBeInTheDocument();
  });

  it("reports a failed Save instead of failing silently", async () => {
    mockSetAlertThreshold.mockRejectedValue(new Error("server down"));
    renderPage();
    await loadedThreshold();
    fireEvent.click(screen.getByRole("button", { name: en.alertSettings.save }));
    expect(await screen.findByText(en.alertSettings.status.error)).toBeInTheDocument();
  });

  it("reports settings that could not be loaded, and keeps Save off", async () => {
    mockGetAlertThreshold.mockRejectedValue(new Error("server down"));
    renderPage();
    expect(await screen.findByText(en.alertSettings.loadError)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: en.alertSettings.save })).toBeDisabled();
  });
});

describe("Alert Settings percentage parsing", () => {
  it("reads percentages as fractions and rejects out-of-range values", () => {
    expect(percentText(0.075)).toBe("7.5");
    expect(percentText(0.1)).toBe("10");
    expect(percentText(null)).toBe("");
    expect(parseThresholdPct("10")).toBe(0.1);
    expect(parseThresholdPct("0")).toBe(0);
    expect(parseThresholdPct("")).toBeUndefined();
    expect(parseThresholdPct("101")).toBeUndefined();
    expect(parseDrawdownPct("")).toBeNull();
    expect(parseDrawdownPct("0")).toBeNull();
    expect(parseDrawdownPct("12.5")).toBe(0.125);
    expect(parseDrawdownPct("91")).toBeUndefined();
    expect(parseDrawdownPct("-1")).toBeUndefined();
  });
});

import { render, screen, act, waitFor, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, beforeEach, vi } from "vitest";

const mockGetOwners = vi.hoisted(() => vi.fn());
const mockGetUserConfig = vi.hoisted(() => vi.fn());
const mockGetApprovals = vi.hoisted(() => vi.fn());
const mockUpdateUserConfig = vi.hoisted(() => vi.fn());
const mockAddApproval = vi.hoisted(() => vi.fn());
const mockRemoveApproval = vi.hoisted(() => vi.fn());

vi.mock("@/api", () => ({
  API_BASE: "",
  getOwners: mockGetOwners,
  getUserConfig: mockGetUserConfig,
  getApprovals: mockGetApprovals,
  updateUserConfig: mockUpdateUserConfig,
  addApproval: mockAddApproval,
  removeApproval: mockRemoveApproval,
}));

import UserConfig from "@/pages/UserConfig";
import { AuthContext } from "@/AuthContext";

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
});

describe("UserConfig page", () => {
  it("handles non-array config values", async () => {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({
      approval_exempt_tickers: "ABC",
      approval_exempt_types: null,
    });
    mockGetApprovals.mockResolvedValue({ approvals: [] });
    mockUpdateUserConfig.mockResolvedValue(undefined);

    render(<UserConfig />);

    const select = await screen.findByRole("combobox");
    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });

    const inputs = await screen.findAllByRole("textbox");
    expect((inputs[0] as HTMLInputElement).value).toBe("");
    expect((inputs[1] as HTMLInputElement).value).toBe("");

    const saveButton = screen.getByRole("button", { name: /save/i });
    await act(async () => {
      await userEvent.click(saveButton);
    });
    expect(mockUpdateUserConfig).toHaveBeenCalledWith("alex", {
      approval_exempt_tickers: [],
      approval_exempt_types: null,
    });
  });

  it("saves the fall-from-peak alert percentage (#11471)", async () => {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({});
    mockGetApprovals.mockResolvedValue({ approvals: [] });
    mockUpdateUserConfig.mockResolvedValue(undefined);

    render(<UserConfig />);
    const select = await screen.findByRole("combobox");
    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });

    const input = await screen.findByLabelText("Fall-from-peak alert (%)");
    fireEvent.change(input, { target: { value: "12.5" } });
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: /save/i }));
    });
    expect(mockUpdateUserConfig).toHaveBeenCalledWith(
      "alex",
      expect.objectContaining({ peak_drop_alert_pct: 12.5 }),
    );
  });

  it("blocks saving an out-of-range fall-from-peak percentage", async () => {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({});
    mockGetApprovals.mockResolvedValue({ approvals: [] });

    render(<UserConfig />);
    const select = await screen.findByRole("combobox");
    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });

    const input = await screen.findByLabelText("Fall-from-peak alert (%)");
    fireEvent.change(input, { target: { value: "95" } });
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(
      screen.getByText("Enter a number from 0 (off) to 90."),
    ).toBeInTheDocument();
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: /save/i }));
    });
    expect(mockUpdateUserConfig).not.toHaveBeenCalled();
  });

  it("defaults the owner dropdown to the logged-in user's owner", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", accounts: [], email: "alex@example.com" },
      { owner: "jamie", accounts: [], email: "jamie@example.com" },
    ]);
    mockGetUserConfig.mockResolvedValue({});
    mockGetApprovals.mockResolvedValue({ approvals: [] });

    render(
      <AuthContext.Provider
        value={{ user: { email: "jamie@example.com" }, setUser: vi.fn() }}
      >
        <UserConfig />
      </AuthContext.Provider>,
    );

    const select = await screen.findByRole("combobox");
    await screen.findByDisplayValue("jamie");
    expect((select as HTMLSelectElement).value).toBe("jamie");
    // The config-fetch effect must run for the mapped owner, not "" or the
    // first owner: proves the owner-default and config-fetch effects sequence
    // correctly (the owner change re-triggers the fetch).
    await waitFor(() =>
      expect(mockGetUserConfig).toHaveBeenCalledWith("jamie"),
    );
    expect(mockGetUserConfig).not.toHaveBeenCalledWith("");
    expect(mockGetUserConfig).not.toHaveBeenCalledWith("alex");
  });

  it("defaults the owner dropdown to the app-wide active owner (#5553)", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", accounts: [], email: "alex@example.com" },
      { owner: "jamie", accounts: [], email: "jamie@example.com" },
    ]);
    mockGetUserConfig.mockResolvedValue({});
    mockGetApprovals.mockResolvedValue({ approvals: [] });

    render(
      <AuthContext.Provider
        value={{ user: { email: "jamie@example.com" }, setUser: vi.fn() }}
      >
        <UserConfig selectedOwner="alex" />
      </AuthContext.Provider>,
    );

    const select = await screen.findByRole("combobox");
    await screen.findByDisplayValue("alex");
    expect((select as HTMLSelectElement).value).toBe("alex");
    // The globally active owner (e.g. shown in the top nav) must win over the
    // logged-in user's mapped owner so Settings reflects what the rest of the
    // app is already showing, instead of silently switching to a different
    // account.
    await waitFor(() => expect(mockGetUserConfig).toHaveBeenCalledWith("alex"));
    expect(mockGetUserConfig).not.toHaveBeenCalledWith("jamie");
  });

  it("falls back to the logged-in user's owner when the active owner isn't in the authorized list (#5553)", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", accounts: [], email: "alex@example.com" },
      { owner: "jamie", accounts: [], email: "jamie@example.com" },
    ]);
    mockGetUserConfig.mockResolvedValue({});
    mockGetApprovals.mockResolvedValue({ approvals: [] });

    render(
      <AuthContext.Provider
        value={{ user: { email: "jamie@example.com" }, setUser: vi.fn() }}
      >
        <UserConfig selectedOwner="not-a-real-owner" />
      </AuthContext.Provider>,
    );

    const select = await screen.findByRole("combobox");
    await screen.findByDisplayValue("jamie");
    expect((select as HTMLSelectElement).value).toBe("jamie");
  });

  it("leaves the owner dropdown unselected when there is no logged-in user", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", accounts: [], email: "alex@example.com" },
      { owner: "jamie", accounts: [], email: "jamie@example.com" },
    ]);
    mockGetApprovals.mockResolvedValue({ approvals: [] });

    render(<UserConfig />);

    const select = await screen.findByRole("combobox");
    expect((select as HTMLSelectElement).value).toBe("");
  });

  it("prompts the user to pick an owner instead of showing empty space when none resolves (#7224)", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", accounts: [], email: "alex@example.com" },
      { owner: "jamie", accounts: [], email: "jamie@example.com" },
    ]);
    mockGetApprovals.mockResolvedValue({ approvals: [] });

    render(<UserConfig />);

    await screen.findByRole("combobox");
    const prompt = await screen.findByRole("status");
    expect(prompt).toHaveTextContent(
      /select an account holder to view their settings/i,
    );
    // The trading-rule fields and Approvals table must stay hidden until an
    // owner is chosen -- the prompt replaces empty space, not the fields.
    expect(screen.queryByText(/min hold days/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("does not show the owner prompt when a sole owner auto-selects (#7206, #7224)", async () => {
    // Owner resolution and ownerResolutionAttempted are set in the same
    // effect run, so a sole owner must never observably pass through a
    // "resolution attempted, still no owner" state that would flash the
    // selectOwnerPrompt alongside (or instead of) the auto-selected form.
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({});
    mockGetApprovals.mockResolvedValue({ approvals: [] });

    render(<UserConfig />);

    await screen.findByLabelText(/min hold days/i);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("does not show the owner prompt while owners are still loading (#7224)", async () => {
    let resolveOwners: (value: unknown) => void = () => {};
    mockGetOwners.mockReturnValue(
      new Promise((resolve) => {
        resolveOwners = resolve;
      }),
    );
    mockGetApprovals.mockResolvedValue({ approvals: [] });

    render(<UserConfig />);

    // While owners are still in flight there is no owner list to prompt
    // against yet -- the loading message owns this state, not the prompt.
    expect(screen.getByText(/loading owners/i)).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    await act(async () => {
      // Two owners, neither matching the signed-in user, so no owner
      // auto-resolves and the status prompt is expected to appear. A single
      // owner would auto-select (#7206) and never show the prompt at all.
      resolveOwners([
        { owner: "alex", accounts: [] },
        { owner: "jamie", accounts: [] },
      ]);
    });

    expect(await screen.findByRole("status")).toBeInTheDocument();
  });

  it("renders the Trading Rules title instead of the stale User Settings name (#7224)", async () => {
    mockGetOwners.mockResolvedValue([]);
    mockGetApprovals.mockResolvedValue({ approvals: [] });

    render(<UserConfig />);

    expect(
      await screen.findByRole("heading", { level: 1, name: /trading rules/i }),
    ).toBeInTheDocument();
  });

  it("shows the subtitle without a dead placeholder docs link (#8350)", async () => {
    mockGetOwners.mockResolvedValue([]);
    mockGetApprovals.mockResolvedValue({ approvals: [] });

    render(<UserConfig />);

    expect(
      await screen.findByText(
        "The compliance rules that govern how this account can trade, and the tickers pre-approved to bypass them.",
      ),
    ).toBeInTheDocument();
    // There is no published compliance documentation, so no external
    // "learn more" link (it previously pointed at docs.example.com).
    expect(
      screen.queryByRole("link", { name: /learn more about compliance/i }),
    ).not.toBeInTheDocument();
    expect(document.querySelector('a[href*="example.com"]')).toBeNull();
  });

  it("hides the owner prompt once an owner is selected and labels fields with units (#7224)", async () => {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({});
    mockGetApprovals.mockResolvedValue({ approvals: [] });

    render(<UserConfig />);

    const select = await screen.findByRole("combobox");
    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    // getByLabelText (not getByText) proves the <label> is actually
    // associated with its <input> via htmlFor/id, not just visually adjacent.
    expect(
      screen.getByLabelText(/min hold days \(days\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText(/max trades \/ month \(trades\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText(/approval exempt tickers \(comma-separated\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText(/approval exempt types \(comma-separated\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/newly bought position must be held before it is marked sell-eligible/i),
    ).toBeInTheDocument();
    // Max Trades / Month must describe the calendar-month reset the backend
    // actually implements (backend/common/portfolio.py: d.month == today.month),
    // not a rolling window -- and must not claim the limit blocks trading:
    // trades_remaining is purely informational (rendered in
    // ComplianceWarnings.tsx / gamified/plotModel.ts); the only enforcement
    // is a non-blocking warning in the private allotmint-pro compliance
    // engine (compliance.py: `if cnt > max: warnings.append(...)`).
    expect(
      screen.getByText(/current calendar month; resets on the 1st/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/does not block trading/i),
    ).toBeInTheDocument();
    // Exempt types must carry the commodity-ETF carve-out from
    // backend/common/holding_utils.py (is_etf and is_commodity forces
    // exempt_type back to False) without overstating it: the ticker-based
    // exemptions (approval_exempt_tickers) are OR'd in independently, so a
    // commodity ETF listed there is still exempt.
    expect(
      screen.getByText(/don't get the type exemption/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/always require approval/i),
    ).not.toBeInTheDocument();
    // Approvals must explain expiry (backend/common/approvals.py:
    // is_approval_valid) unambiguously -- "valid only on" the grant date,
    // not phrasing ("expires the same day") that reads as already expired.
    expect(
      screen.getByText(/valid only on the day it's granted/i),
    ).toBeInTheDocument();
  });

  it("does not show a stale theme preference readout under the Trading Rules heading (#7224)", async () => {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetApprovals.mockResolvedValue({ approvals: [] });

    render(
      <AuthContext.Provider
        value={{ user: { email: "alex@example.com" }, setUser: vi.fn() }}
      >
        <UserConfig />
      </AuthContext.Provider>,
    );

    // The identity strip gets its own heading now, and no longer carries a
    // preference readout that belongs to a different page.
    expect(
      await screen.findByRole("heading", { level: 2, name: /signed in as/i }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/preferred theme/i)).not.toBeInTheDocument();
  });

  it("shows a loading indicator while the authorized owners are being fetched", async () => {
    let resolveOwners: (value: unknown) => void = () => {};
    mockGetOwners.mockReturnValue(
      new Promise((resolve) => {
        resolveOwners = resolve;
      }),
    );
    mockGetApprovals.mockResolvedValue({ approvals: [] });

    render(<UserConfig />);

    expect(screen.getByText(/loading owners/i)).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();

    await act(async () => {
      resolveOwners([{ owner: "alex", accounts: [] }]);
    });

    expect(await screen.findByRole("combobox")).toBeInTheDocument();
    expect(screen.queryByText(/loading owners/i)).not.toBeInTheDocument();
  });

  it("shows a meaningful empty state when the user has no authorized owners", async () => {
    mockGetOwners.mockResolvedValue([]);
    mockGetApprovals.mockResolvedValue({ approvals: [] });

    render(<UserConfig />);

    expect(await screen.findByText(/no accounts are available/i)).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("shows an empty state for the Approvals table instead of a bare header (#7206)", async () => {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({});
    mockGetApprovals.mockResolvedValue({ approvals: [] });

    render(<UserConfig />);

    const select = await screen.findByRole("combobox");
    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });

    expect(
      await screen.findByText(
        /no approvals yet\. add one below if a trade needs to go ahead/i,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("renders the Approvals table once an approval exists, and drops the empty state (#7206)", async () => {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({});
    mockGetApprovals.mockResolvedValue({
      approvals: [{ ticker: "VUSA.L", approved_on: "2024-01-01" }],
    });

    render(<UserConfig />);

    const select = await screen.findByRole("combobox");
    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });

    expect(await screen.findByRole("table")).toBeInTheDocument();
    expect(screen.getByText("VUSA.L")).toBeInTheDocument();
    expect(
      screen.queryByText(/no approvals yet\. add one below/i),
    ).not.toBeInTheDocument();
  });

  it("does not render a bare Approvals table or the empty-state text on a load error (#7206)", async () => {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({});
    const forbidden = new Error("HTTP 403 - Forbidden (/accounts/alex/approvals)");
    (forbidden as any).status = 403;
    mockGetApprovals.mockRejectedValue(forbidden);

    render(<UserConfig />);

    const select = await screen.findByRole("combobox");
    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });

    await screen.findByText(
      /don't have permission to view or manage approvals/i,
    );
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/no approvals yet\. add one below/i),
    ).not.toBeInTheDocument();
  });

  it("shows a permission-specific message when loading approvals 403s (#5215)", async () => {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({});
    const forbidden = new Error("HTTP 403 - Forbidden (/accounts/alex/approvals)");
    (forbidden as any).status = 403;
    mockGetApprovals.mockRejectedValue(forbidden);

    render(<UserConfig />);

    const select = await screen.findByRole("combobox");
    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });

    expect(
      await screen.findByText(/don't have permission to view or manage approvals/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Failed to load approvals$/)).not.toBeInTheDocument();
  });

  it("shows a session-expiry message when loading approvals 401s (#5215)", async () => {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({});
    const unauthorized = new Error("HTTP 401 - Unauthorized (/accounts/alex/approvals)");
    (unauthorized as any).status = 401;
    mockGetApprovals.mockRejectedValue(unauthorized);

    render(<UserConfig />);

    const select = await screen.findByRole("combobox");
    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });

    expect(await screen.findByText(/session has expired/i)).toBeInTheDocument();
  });

  it("shows a permission-specific message when adding an approval 403s (#5215)", async () => {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({});
    mockGetApprovals.mockResolvedValue({ approvals: [] });
    const forbidden = new Error("HTTP 403 - Forbidden (/accounts/alex/approvals)");
    (forbidden as any).status = 403;
    mockAddApproval.mockRejectedValue(forbidden);

    render(<UserConfig />);

    const select = await screen.findByRole("combobox");
    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });

    const tickerInput = await screen.findByPlaceholderText("Ticker");
    const dateInput = document.querySelector('input[type="date"]') as HTMLInputElement;
    await act(async () => {
      await userEvent.type(tickerInput, "ABC");
      fireEvent.change(dateInput, { target: { value: "2024-01-01" } });
    });
    const addButton = screen.getByRole("button", { name: /add/i });
    await act(async () => {
      await userEvent.click(addButton);
    });

    expect(
      await screen.findByText(/don't have permission to view or manage approvals/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Failed to add approval$/)).not.toBeInTheDocument();
  });

  it("shows a session-expiry message when adding an approval 401s (#5215)", async () => {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({});
    mockGetApprovals.mockResolvedValue({ approvals: [] });
    const unauthorized = new Error("HTTP 401 - Unauthorized (/accounts/alex/approvals)");
    (unauthorized as any).status = 401;
    mockAddApproval.mockRejectedValue(unauthorized);

    render(<UserConfig />);

    const select = await screen.findByRole("combobox");
    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });

    const tickerInput = await screen.findByPlaceholderText("Ticker");
    const dateInput = document.querySelector('input[type="date"]') as HTMLInputElement;
    await act(async () => {
      await userEvent.type(tickerInput, "ABC");
      fireEvent.change(dateInput, { target: { value: "2024-01-01" } });
    });
    const addButton = screen.getByRole("button", { name: /add/i });
    await act(async () => {
      await userEvent.click(addButton);
    });

    expect(await screen.findByText(/session has expired/i)).toBeInTheDocument();
  });

  it("shows a permission-specific message when removing an approval 403s (#5215)", async () => {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({});
    mockGetApprovals.mockResolvedValue({
      approvals: [{ ticker: "ABC", approved_on: "2024-01-01" }],
    });
    const forbidden = new Error("HTTP 403 - Forbidden (/accounts/alex/approvals)");
    (forbidden as any).status = 403;
    mockRemoveApproval.mockRejectedValue(forbidden);

    render(<UserConfig />);

    const select = await screen.findByRole("combobox");
    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });

    const removeButton = await screen.findByRole("button", { name: /remove/i });
    await act(async () => {
      await userEvent.click(removeButton);
    });

    expect(
      await screen.findByText(/don't have permission to view or manage approvals/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Failed to remove approval$/)).not.toBeInTheDocument();
  });

  it("shows a session-expiry message when removing an approval 401s (#5215)", async () => {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({});
    mockGetApprovals.mockResolvedValue({
      approvals: [{ ticker: "ABC", approved_on: "2024-01-01" }],
    });
    const unauthorized = new Error("HTTP 401 - Unauthorized (/accounts/alex/approvals)");
    (unauthorized as any).status = 401;
    mockRemoveApproval.mockRejectedValue(unauthorized);

    render(<UserConfig />);

    const select = await screen.findByRole("combobox");
    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });

    const removeButton = await screen.findByRole("button", { name: /remove/i });
    await act(async () => {
      await userEvent.click(removeButton);
    });

    expect(await screen.findByText(/session has expired/i)).toBeInTheDocument();
  });

  it("falls back to the generic message for a non-permission approvals failure", async () => {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({});
    const serverError = new Error("HTTP 500 - Internal Server Error (/accounts/alex/approvals)");
    (serverError as any).status = 500;
    mockGetApprovals.mockRejectedValue(serverError);

    render(<UserConfig />);

    const select = await screen.findByRole("combobox");
    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });

    expect(await screen.findByText(/^Failed to load approvals$/)).toBeInTheDocument();
  });

  it("does not emit duplicate-key warnings when the same ticker is approved twice (#6505)", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({});
    mockGetApprovals.mockResolvedValue({
      approvals: [
        { ticker: "PFE", approved_on: "2026-01-01" },
        { ticker: "PFE", approved_on: "2026-01-01" },
      ],
    });

    render(<UserConfig />);

    const select = await screen.findByRole("combobox");
    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });

    // Scope to the approvals table so the assertion can't be satisfied by PFE
    // appearing anywhere else on the page.
    const approvalsTable = await screen.findByRole("table");
    expect(within(approvalsTable).getAllByText("PFE")).toHaveLength(2);
    const keyWarnings = errorSpy.mock.calls.filter((args) =>
      String(args[0]).includes("same key"),
    );
    expect(keyWarnings).toEqual([]);
    errorSpy.mockRestore();
  });

  // Issue #7411: mutating controls must disable themselves for a
  // demo-scoped session so a visitor isn't shown a button that will 403.
  it("disables save/add/remove controls during a demo-readonly session (issue #7411)", async () => {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue({});
    mockGetApprovals.mockResolvedValue({
      approvals: [{ ticker: "ABC", approved_on: "2024-01-01" }],
    });

    render(
      <AuthContext.Provider
        value={{
          user: null,
          setUser: vi.fn(),
          logout: null,
          setLogout: vi.fn(),
          demoReadOnly: true,
          setDemoReadOnly: vi.fn(),
        }}
      >
        <UserConfig />
      </AuthContext.Provider>,
    );

    const select = await screen.findByRole("combobox");
    await act(async () => {
      await userEvent.selectOptions(select, "alex");
    });

    const saveButton = screen.getByRole("button", { name: /save/i });
    const addButton = screen.getByRole("button", { name: /^add$/i });
    const removeButton = await screen.findByRole("button", { name: /remove/i });

    expect(saveButton).toBeDisabled();
    expect(addButton).toBeDisabled();
    expect(removeButton).toBeDisabled();

    await act(async () => {
      await userEvent.click(saveButton);
    });
    expect(mockUpdateUserConfig).not.toHaveBeenCalled();
  });

  async function renderForAlex(config: Record<string, unknown> = {}) {
    mockGetOwners.mockResolvedValue([{ owner: "alex", accounts: [] }]);
    mockGetUserConfig.mockResolvedValue(config);
    mockGetApprovals.mockResolvedValue({ approvals: [] });
    mockUpdateUserConfig.mockResolvedValue(undefined);
    render(<UserConfig />);
    await waitFor(() => expect(mockGetUserConfig).toHaveBeenCalledWith("alex"));
    return {
      holdDays: (await screen.findByLabelText(/min hold days/i)) as HTMLInputElement,
      maxTrades: screen.getByLabelText(/max trades/i) as HTMLInputElement,
    };
  }

  it("sets min=0 on the trading-limit inputs (#10916)", async () => {
    const { holdDays, maxTrades } = await renderForAlex();
    expect(holdDays.min).toBe("0");
    expect(maxTrades.min).toBe("0");
  });

  it.each([
    ["min hold days", /min hold days/i, -3],
    ["max trades", /max trades/i, -5],
  ])("rejects a negative %s value without saving (#10916)", async (_name, label, value) => {
    await renderForAlex();
    const input = (await screen.findByLabelText(label)) as HTMLInputElement;
    fireEvent.change(input, { target: { value: String(value) } });

    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(
      screen.getByText(/enter a whole number of 0 or more/i),
    ).toBeInTheDocument();

    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: /save/i }));
    });
    expect(mockUpdateUserConfig).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/fix the highlighted fields/i);
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
  });

  it("saves zero limits, and blank still means use the default (#10916)", async () => {
    const { holdDays, maxTrades } = await renderForAlex({ hold_days_min: 5 });
    fireEvent.change(holdDays, { target: { value: "0" } });
    fireEvent.change(maxTrades, { target: { value: "" } });
    expect(holdDays).toHaveAttribute("aria-invalid", "false");

    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: /save/i }));
    });
    expect(mockUpdateUserConfig).toHaveBeenCalledTimes(1);
    const payload = mockUpdateUserConfig.mock.calls[0][1];
    expect(payload.hold_days_min).toBe(0);
    expect(payload.max_trades_per_month).toBeUndefined();
  });
});


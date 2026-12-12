import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import ScenarioTester from "@/pages/ScenarioTester";
import { AuthContext } from "@/AuthContext";

// Create mocks before vi.mock call
const mockGetEvents = vi.fn();
const mockGetOwners = vi.fn();
const mockGetPortfolio = vi.fn();
const mockRunStrategyStress = vi.fn();
const mockRunFxScenario = vi.fn();
const mockListSavedScenarios = vi.fn();
const mockSaveScenario = vi.fn();
const mockDeleteSavedScenario = vi.fn();

vi.mock("@/api", () => ({
  getEvents: () => mockGetEvents(),
  getOwners: () => mockGetOwners(),
  getPortfolio: (...args: unknown[]) => mockGetPortfolio(...args),
  runStrategyStress: (...args: unknown[]) => mockRunStrategyStress(...args),
  applyStrategy: vi.fn(),
  runFxScenario: (params: any) => mockRunFxScenario(params),
  listSavedScenarios: (...args: unknown[]) => mockListSavedScenarios(...args),
  saveScenario: (...args: unknown[]) => mockSaveScenario(...args),
  deleteSavedScenario: (...args: unknown[]) => mockDeleteSavedScenario(...args),
}));

const renderPage = () =>
  render(
    <MemoryRouter>
      <ScenarioTester />
    </MemoryRouter>,
  );

const renderPageAs = (email: string) =>
  render(
    <AuthContext.Provider
      value={{
        user: { email },
        setUser: () => {},
        logout: null,
        setLogout: () => {},
        demoReadOnly: false,
        setDemoReadOnly: () => {},
      }}
    >
      <MemoryRouter>
        <ScenarioTester />
      </MemoryRouter>
    </AuthContext.Provider>,
  );

const familyOwners = [
  { owner: "alex", full_name: "Alex Leonard", email: "alex@example.com", accounts: ["isa"] },
  { owner: "steve", full_name: "Steve Leonard", email: "steve@example.com", accounts: ["isa"] },
];

describe("ScenarioTester page", () => {
  beforeEach(() => {
    // The page persists scenario.selectedOwners to localStorage, so without
    // this a previous test's selection is restored on mount and fires extra
    // getPortfolio calls in the next one.
    localStorage.clear();
    mockGetEvents.mockReset();
    mockGetOwners.mockReset();
    mockGetPortfolio.mockReset();
    mockRunStrategyStress.mockReset();
    mockRunFxScenario.mockReset();
    mockListSavedScenarios.mockReset();
    mockSaveScenario.mockReset();
    mockDeleteSavedScenario.mockReset();
    mockListSavedScenarios.mockResolvedValue({ scenarios: [] });

    // Provide default mock implementations
    mockGetEvents.mockResolvedValue([]);
    mockGetOwners.mockResolvedValue([]);
    mockGetPortfolio.mockResolvedValue({ holdings: [], cash: [] } as any);
  });

  it("saves a named scenario to the server and includes it in the stress test (#12206)", async () => {
    localStorage.setItem(
      "scenario.customHoldings",
      JSON.stringify([{ ticker: "ABC", units: 10, price: 5, name: "" }]),
    );
    mockGetOwners.mockResolvedValue([
      { owner: "alex", accounts: ["isa"], full_name: "Alex Leonard" },
    ]);
    mockGetEvents.mockResolvedValue([{ id: "covid", name: "Covid crash" }]);
    mockSaveScenario.mockResolvedValue({
      id: "scn-1",
      name: "Sell X",
      holdings: [],
      created_at: "",
      updated_at: "",
    });
    mockRunStrategyStress.mockResolvedValue({
      event: { id: "covid", name: "Covid crash", date: "2020-02-19" },
      horizons: ["1m"],
      portfolio: null,
      scenarios: [
        {
          id: "scn-1",
          name: "Sell X",
          hypothetical: true,
          baseline_total_value_gbp: 50,
          horizons: {
            "1m": { return_pct: -8, coverage_pct: 100, return_basis: "price", missing: [] },
          },
        },
      ],
      strategies: [],
      disclaimer: "",
    });

    renderPage();
    await screen.findByText("Hypothetical: saved scenarios never change your real holdings or transactions.");
    fireEvent.change(screen.getByLabelText("Scenario name"), { target: { value: "Sell X" } });
    fireEvent.click(screen.getByRole("button", { name: "Save to server" }));

    await waitFor(() =>
      expect(mockSaveScenario).toHaveBeenCalledWith("alex", {
        name: "Sell X",
        holdings: [{ ticker: "ABC", name: "ABC", units: 10, market_value_gbp: 50 }],
      }),
    );
    expect(await screen.findByRole("checkbox", { name: "Show in stress test: Sell X" })).toBeChecked();

    await screen.findByRole("option", { name: "Covid crash" });
    fireEvent.change(screen.getByLabelText("Event"), { target: { value: "covid" } });
    fireEvent.click(screen.getByRole("button", { name: "Run stress test" }));
    await waitFor(() =>
      expect(mockRunStrategyStress).toHaveBeenCalledWith("alex", {
        event_id: "covid",
        horizons: ["1m", "3m", "1y"],
        scenario_ids: ["scn-1"],
      }),
    );
    expect(await screen.findByTestId("stress-scenario-row")).toHaveTextContent("Hypothetical saved scenario");
  });

  it("reloads a saved scenario as editable positions (#12206)", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", accounts: ["isa"], full_name: "Alex Leonard" },
    ]);
    mockListSavedScenarios.mockResolvedValue({
      scenarios: [
        {
          id: "scn-9",
          name: "Buy Y",
          holdings: [{ ticker: "YYY", name: "Why", units: 4, market_value_gbp: 200 }],
          created_at: "",
          updated_at: "",
        },
      ],
    });

    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Load" }));

    expect(await screen.findByDisplayValue("YYY")).toBeInTheDocument();
    expect(screen.getByDisplayValue("50")).toBeInTheDocument();
    expect(mockListSavedScenarios).toHaveBeenCalledWith("alex");
  });

  it("has no reporting date picker", async () => {
    renderPage();
    await waitFor(() => expect(mockGetOwners).toHaveBeenCalled());
    expect(screen.queryByText("Reporting date")).toBeNull();
    expect(screen.queryByRole("button", { name: "Use latest data" })).toBeNull();
  });

  it("runs the strategy stress test for the first selected portfolio", async () => {
    localStorage.setItem("scenario.selectedOwners", JSON.stringify(["beth"]));
    mockGetEvents.mockResolvedValue([{ id: "covid", name: "Covid crash" }]);
    mockGetOwners.mockResolvedValueOnce([
      { owner: "alex", accounts: ["isa"], full_name: "Alex Leonard" },
      { owner: "beth", accounts: ["isa"], full_name: "Beth Leonard" },
    ]);
    mockGetPortfolio.mockResolvedValue({ accounts: [] } as any);
    mockRunStrategyStress.mockResolvedValueOnce({
      event: { id: "covid", name: "Covid crash", date: "2020-02-19" },
      horizons: ["1m"],
      portfolio: {
        baseline_total_value_gbp: 1000,
        horizons: {
          "1m": { return_pct: -15, coverage_pct: 100, return_basis: "total", missing: [] },
        },
      },
      strategies: [],
      disclaimer: "",
    });

    renderPage();

    const owner = await screen.findByLabelText("Stress test portfolio:");
    expect((owner as HTMLSelectElement).value).toBe("beth");
    await screen.findByRole("option", { name: "Covid crash" });
    fireEvent.change(screen.getByLabelText("Event"), {
      target: { value: "covid" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Run stress test" }));

    await waitFor(() =>
      expect(mockRunStrategyStress).toHaveBeenCalledWith("beth", {
        event_id: "covid",
        horizons: ["1m", "3m", "1y"],
      }),
    );
    expect(await screen.findByText("-15.00%")).toBeInTheDocument();
    // The scenario page cannot apply strategies, so no Apply buttons.
    expect(screen.queryByRole("button", { name: /Apply/ })).toBeNull();
  });

  it("keeps a loaded portfolio when a second one is selected", async () => {
    mockGetOwners.mockResolvedValueOnce([
      { owner: "alex", accounts: ["isa"], full_name: "Alex Leonard" },
      { owner: "beth", accounts: ["isa"], full_name: "Beth Leonard" },
    ]);
    mockGetPortfolio.mockResolvedValue({ accounts: [] } as any);

    renderPage();

    await screen.findByRole("option", { name: "Alex Leonard" });
    const checkboxes = screen.getAllByRole("checkbox");
    fireEvent.click(checkboxes[0]);
    await screen.findByText("Loaded");
    fireEvent.click(checkboxes[1]);

    await waitFor(() => expect(screen.getAllByText("Loaded")).toHaveLength(2));
    expect(screen.queryByText("Loading…")).toBeNull();
  });

  it("fires exactly one GET /portfolio/{owner} request when a single portfolio is selected (#7105)", async () => {
    mockGetEvents.mockResolvedValueOnce([]);
    mockGetOwners.mockResolvedValueOnce([
      { owner: "alex", accounts: ["isa"], full_name: "Alex Leonard" },
    ]);
    mockGetPortfolio.mockResolvedValue({
      accounts: [],
    } as any);

    renderPage();

    await screen.findByText("Alex Leonard");
    const [ownerCheckbox] = screen.getAllByRole("checkbox");
    fireEvent.click(ownerCheckbox);

    await screen.findByText("Loaded");

    expect(mockGetPortfolio).toHaveBeenCalledTimes(1);
  });

  it("requests the bare owner (#8576)", async () => {
    mockGetEvents.mockResolvedValueOnce([]);
    mockGetOwners.mockResolvedValueOnce([
      { owner: "alex", accounts: ["isa"], full_name: "Alex Leonard" },
      { owner: "beth", accounts: ["isa"], full_name: "Beth Leonard" },
    ]);
    mockGetPortfolio.mockResolvedValue({ accounts: [] } as any);

    renderPage();

    await screen.findByRole("option", { name: "Beth Leonard" });
    fireEvent.click(
      screen.getByRole("button", { name: /select all portfolios/i }),
    );

    await waitFor(() => expect(mockGetPortfolio).toHaveBeenCalledTimes(2));
    const owners = mockGetPortfolio.mock.calls.map(([owner]) => owner);
    expect(owners.sort()).toEqual(["alex", "beth"]);
    for (const owner of owners) {
      expect(owner).not.toContain("::");
    }
  });

  it("does not refetch a loaded portfolio when a second owner is selected (#7105)", async () => {
    mockGetEvents.mockResolvedValueOnce([]);
    mockGetOwners.mockResolvedValueOnce([
      { owner: "alex", accounts: ["isa"], full_name: "Alex Leonard" },
      { owner: "beth", accounts: ["isa"], full_name: "Beth Leonard" },
    ]);
    mockGetPortfolio.mockResolvedValue({ accounts: [] } as any);

    renderPage();

    await screen.findByRole("option", { name: "Alex Leonard" });
    const checkboxes = screen.getAllByRole("checkbox");
    fireEvent.click(checkboxes[0]);
    await waitFor(() => expect(mockGetPortfolio).toHaveBeenCalledTimes(1));

    // Selecting a second owner re-runs the load effect for BOTH owners. Alex
    // is already loaded, so only Beth should hit the network.
    fireEvent.click(checkboxes[1]);
    await waitFor(() => expect(mockGetPortfolio).toHaveBeenCalledTimes(2));

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mockGetPortfolio).toHaveBeenCalledTimes(2);
  });

  it("does not refetch a loaded portfolio behind a newly-queued one on Select all (#7105)", async () => {
    mockGetEvents.mockResolvedValueOnce([]);
    mockGetOwners.mockResolvedValueOnce([
      { owner: "alex", accounts: ["isa"], full_name: "Alex Leonard" },
      { owner: "beth", accounts: ["isa"], full_name: "Beth Leonard" },
    ]);
    mockGetPortfolio.mockResolvedValue({ accounts: [] } as any);

    renderPage();

    await screen.findByRole("option", { name: "Beth Leonard" });
    // Load the SECOND owner first, so "Select all" walks an unloaded owner
    // (alex) before the loaded one (beth).
    fireEvent.click(screen.getAllByRole("checkbox")[1]);
    await waitFor(() => expect(mockGetPortfolio).toHaveBeenCalledTimes(1));

    fireEvent.click(
      screen.getByRole("button", { name: /select all portfolios/i }),
    );

    // Only alex is missing, so exactly one further request may go out. Beth's
    // guard must not be skipped just because alex queued an update first.
    await waitFor(() => expect(mockGetPortfolio).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mockGetPortfolio).toHaveBeenCalledTimes(2);
  });

  it("retries a failed portfolio load when the same owner is re-selected (#7136)", async () => {
    mockGetEvents.mockResolvedValueOnce([]);
    mockGetOwners.mockResolvedValueOnce([
      { owner: "alex", accounts: ["isa"], full_name: "Alex Leonard" },
    ]);

    // First attempt fails.
    mockGetPortfolio.mockRejectedValueOnce(new Error("network down"));

    renderPage();

    await screen.findByText("Alex Leonard");
    const [ownerCheckbox] = screen.getAllByRole("checkbox");

    // Select the owner -> triggers fetch #1, which rejects.
    fireEvent.click(ownerCheckbox);
    await waitFor(() => expect(mockGetPortfolio).toHaveBeenCalledTimes(1));

    // Let the rejection propagate through the .catch handler so the key is
    // removed from requestedPortfolioKeys before we retry.
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Arm the retry to succeed.
    mockGetPortfolio.mockResolvedValueOnce({ accounts: [] } as any);

    // The checkbox is a toggle: the first click selected the owner, so we
    // must deselect and re-select to trigger a fresh load attempt.
    fireEvent.click(ownerCheckbox); // deselect
    fireEvent.click(ownerCheckbox); // re-select -> fetch #2

    // If the .catch handler failed to delete the key, the dedup guard would
    // suppress this call and the assertion below would fail.
    await waitFor(() => expect(mockGetPortfolio).toHaveBeenCalledTimes(2));

    // And no further requests should fire once the retry succeeds.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mockGetPortfolio).toHaveBeenCalledTimes(2);
  });

  it("defaults the stress-test owner to the signed-in user (#10815)", async () => {
    mockGetOwners.mockResolvedValueOnce(familyOwners);

    renderPageAs("steve@example.com");

    const owner = (await screen.findByLabelText(
      "Stress test portfolio:",
    )) as HTMLSelectElement;
    await waitFor(() => expect(owner.value).toBe("steve"));
  });

  it("keeps an explicit stress-test owner choice over the signed-in user (#10815)", async () => {
    mockGetOwners.mockResolvedValueOnce(familyOwners);

    renderPageAs("steve@example.com");

    const owner = (await screen.findByLabelText(
      "Stress test portfolio:",
    )) as HTMLSelectElement;
    await waitFor(() => expect(owner.value).toBe("steve"));
    fireEvent.change(owner, { target: { value: "alex" } });
    expect(owner.value).toBe("alex");
  });

  it("keeps the first selected portfolio ahead of the signed-in user (#10815)", async () => {
    localStorage.setItem("scenario.selectedOwners", JSON.stringify(["alex"]));
    mockGetOwners.mockResolvedValueOnce(familyOwners);
    mockGetPortfolio.mockResolvedValue({ accounts: [] } as any);

    renderPageAs("steve@example.com");

    const owner = (await screen.findByLabelText(
      "Stress test portfolio:",
    )) as HTMLSelectElement;
    await screen.findByRole("option", { name: "Steve Leonard" });
    expect(owner.value).toBe("alex");
  });

  it("falls back to the first owner when the signed-in user has no owner (#10815)", async () => {
    mockGetOwners.mockResolvedValueOnce(familyOwners);

    renderPageAs("nobody@example.com");

    const owner = (await screen.findByLabelText(
      "Stress test portfolio:",
    )) as HTMLSelectElement;
    await screen.findByRole("option", { name: "Steve Leonard" });
    expect(owner.value).toBe("alex");
  });

  describe("currency shock", () => {
    const gbp = (v: number) =>
      new Intl.NumberFormat("en", { style: "currency", currency: "GBP" }).format(v);

    beforeEach(() => {
      mockGetEvents.mockResolvedValue([]);
    });

    it("runs a USD shock and shows GBP results, exposure and unconverted holdings", async () => {
      mockRunFxScenario.mockResolvedValueOnce([
        {
          owner: "alex",
          baseline_total_value_gbp: 1000,
          shocked_total_value_gbp: 960,
          delta_gbp: -40,
          exposed_value_gbp: 400,
          skipped_unknown_currency: 2,
          unconverted_holdings: [
            { ticker: "NOFX.N", currency: "USD", reason: "no stored FX rate" },
          ],
        },
      ]);
      renderPage();

      fireEvent.click(screen.getByRole("button", { name: "Run currency shock" }));

      await waitFor(() =>
        expect(mockRunFxScenario).toHaveBeenCalledWith({ currency: "USD", pct: -10 }),
      );
      expect(await screen.findByText(gbp(400))).toBeInTheDocument();
      expect(screen.getByText("USD exposure")).toBeInTheDocument();
      expect(screen.getByText(gbp(1000))).toBeInTheDocument();
      expect(screen.getByText(gbp(960))).toBeInTheDocument();
      expect(screen.getByText(gbp(-40))).toBeInTheDocument();
      expect(screen.getByText("-4.00%")).toBeInTheDocument();
      expect(screen.getByText(/NOFX\.N \(USD\)/)).toBeInTheDocument();
      expect(
        screen.getByText("2 holdings with an unknown currency were not shocked."),
      ).toBeInTheDocument();
    });

    it("states the sign convention for the chosen currency", () => {
      renderPage();

      fireEvent.click(screen.getByRole("button", { name: "EUR" }));

      expect(screen.getByText("Change in the GBP value of 1 EUR (%)")).toBeInTheDocument();
      expect(
        screen.getByText(/A negative change means EUR weakens against GBP/),
      ).toBeInTheDocument();
    });

    it.each([
      ["GBP", "-10", "GBP and GBX cannot move against GBP."],
      ["US", "-10", "Enter a 3-letter currency code."],
      ["USD", "-100", "Enter a change above -100% and at most 1000%."],
      ["USD", "1001", "Enter a change above -100% and at most 1000%."],
    ])("blocks currency %s with change %s", (currency, pct, message) => {
      renderPage();

      fireEvent.change(screen.getByLabelText("Currency"), { target: { value: currency } });
      fireEvent.change(screen.getByLabelText(/Change in the GBP value of 1/), {
        target: { value: pct },
      });

      expect(screen.getByRole("button", { name: "Run currency shock" })).toBeDisabled();
      expect(screen.getByText(message)).toBeInTheDocument();
      expect(mockRunFxScenario).not.toHaveBeenCalled();
    });

    it("shows the API error and no results when the shock fails", async () => {
      mockRunFxScenario.mockRejectedValueOnce(new Error("HTTP 400"));
      renderPage();

      fireEvent.click(screen.getByRole("button", { name: "Run currency shock" }));

      expect(await screen.findByText("HTTP 400")).toBeInTheDocument();
      expect(screen.queryByText("USD exposure")).not.toBeInTheDocument();
    });
  });
});

import "@/setupTests";
import { render, screen, within, fireEvent, cleanup, waitFor, act } from "@testing-library/react";
import type { ReactElement } from "react";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { createInstance } from "i18next";
import en from "@/locales/en/translation.json";

import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";

import { PENSION_SETTINGS_SAVE_DELAY_MS } from "@/hooks/usePensionSettings";
import { humanizeForecastError } from "@/utils/forecastErrors";
import { configContext, type ConfigContextValue } from "@/ConfigContext";

const configWith = (relativeViewEnabled: boolean) =>
  ({
    relativeViewEnabled,
    tabs: {},
    theme: "system",
    reportingCurrency: "GBP",
    refreshConfig: async () => {},
    setRelativeViewEnabled: () => {},
  }) as unknown as ConfigContextValue;

type RouteStateMock = {
  mode: "owner";
  setMode: ReturnType<typeof vi.fn>;
  selectedOwner: string;
  setSelectedOwner: ReturnType<typeof vi.fn>;
  selectedGroup: string;
  setSelectedGroup: ReturnType<typeof vi.fn>;
};

let routeState: RouteStateMock;

const mockUseRoute = vi.hoisted(() => vi.fn(() => routeState));

const mockGetOwners = vi.hoisted(() => vi.fn());
const mockGetPensionForecast = vi.hoisted(() => vi.fn());
const mockGetPortfolio = vi.hoisted(() => vi.fn());
const mockGetPensionProfile = vi.hoisted(() => vi.fn());
const mockGetPensionSettings = vi.hoisted(() => vi.fn());
const mockPutPensionSettings = vi.hoisted(() => vi.fn());
const mockGetPensionPlanHistory = vi.hoisted(() =>
  vi.fn(async () => ({ locked: false, entries: [] })),
);
// No saved plan to compare with, so no contribution-gap note (#12049).
const mockGetAllowances = vi.hoisted(() =>
  vi.fn(async () => ({ planned_pension: null })),
);

vi.mock("@/api", async () => {
  const actual = await vi.importActual<typeof import("@/api")>("@/api");
  return {
    ...actual,
    getOwners: mockGetOwners,
    getPensionForecast: mockGetPensionForecast,
    getPortfolio: mockGetPortfolio,
    getPensionProfile: mockGetPensionProfile,
    getPensionSettings: mockGetPensionSettings,
    putPensionSettings: mockPutPensionSettings,
    getPensionPlanHistory: mockGetPensionPlanHistory,
    getAllowances: mockGetAllowances,
  };
});

vi.mock("@/RouteContext", () => ({
  useRoute: mockUseRoute,
}));

function renderWithI18n(ui: ReactElement) {
  const i18n = createInstance();
  i18n.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    // Match src/i18n.ts -- React already escapes, so "2026/27" stays literal.
    interpolation: { escapeValue: false },
  });
  // Account names are links, so the page needs a router around it.
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>, {
    wrapper: ui.type === MemoryRouter ? undefined : MemoryRouter,
  });
}

/** The Forecast button once an owner is chosen and their settings are in. */
async function readyForecastButton() {
  const button = screen.getByRole("button", { name: /^forecast$/i });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}

describe("PensionForecast page", () => {
  beforeEach(() => {
    // Displayed ages are calendar ages derived from the DOB, so pin "today"
    // (only Date -- real timers keep userEvent/findBy* working).
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 6));
    routeState = {
      mode: "owner",
      setMode: vi.fn(),
      selectedOwner: "",
      setSelectedOwner: vi.fn(),
      selectedGroup: "",
      setSelectedGroup: vi.fn(),
    };
    mockUseRoute.mockImplementation(() => routeState);
    // Default: no portfolio accounts, so the pension-pot seeding effect
    // (#7211) resolves harmlessly for tests that don't care about it.
    mockGetPortfolio.mockResolvedValue({
      owner: "",
      as_of: "",
      trades_this_month: 0,
      trades_remaining: 0,
      total_value_estimate_gbp: 0,
      accounts: [],
    });
    mockGetPensionSettings.mockResolvedValue({});
    mockPutPensionSettings.mockResolvedValue({});
    // The page runs a forecast on arrival (#11869), and clearAllMocks keeps the
    // previous test's response. Default to one that never settles, so a test
    // that wants forecast figures has to ask for them (#11948).
    mockGetPensionForecast.mockReset().mockReturnValue(new Promise(() => {}));
    // Default: no dob on file, so the form falls back to its "unknown" age
    // copy and leaves the retirement age for the backend to default.
    mockGetPensionProfile.mockRejectedValue(
      Object.assign(new Error("missing or invalid dob"), { status: 400 }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("shows where to check things with official services (#12133)", async () => {
    mockGetOwners.mockResolvedValue([]);
    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    expect(
      await screen.findByRole("heading", { name: /Check this elsewhere/ }),
    ).toBeInTheDocument();
  });

  it.each([
    [new Date(2027, 3, 5), false],
    [new Date(2027, 3, 6), true],
  ])("on %s warns that the tax rules are old: %s (#12099)", async (today, warns) => {
    vi.setSystemTime(today);
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    await readyForecastButton();

    expect(screen.queryByTestId("tax-rules-warning") !== null).toBe(warns);
  });

  it("restores the owner's saved settings", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockResolvedValue({
      death_age: 95,
      retirement_age: 60,
      state_pension_annual: 9000,
      monthly_savings: 400,
      household: "couple",
      career_path: "accelerated",
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    await screen.findByDisplayValue("95");
    expect(screen.getByLabelText(/^retirement age$/i)).toHaveValue(60);
    expect(screen.getByDisplayValue("9000")).toBeInTheDocument();
    expect(screen.getByLabelText(/monthly pension contribution/i)).toHaveValue("400");
    expect(screen.getByLabelText(/investment growth/i)).toHaveValue("2");
    expect(screen.getByRole("button", { name: /couple/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(mockPutPensionSettings).not.toHaveBeenCalled();
  });

  it("shows a loading state, not defaults or 'no accounts', until data arrives", async () => {
    let resolveOwners!: (v: unknown) => void;
    let resolveSettings!: (v: unknown) => void;
    mockGetOwners.mockReturnValue(new Promise((r) => (resolveOwners = r)));
    mockGetPensionSettings.mockReturnValue(
      new Promise((r) => (resolveSettings = r)),
    );

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    const noAccounts = /no accounts found for this account holder yet/i;
    expect(screen.queryByText(noAccounts)).not.toBeInTheDocument();
    expect(screen.queryByText(/£\d/, { selector: "dd" })).toBeNull();
    expect(screen.getAllByText(/loading accounts/i).length).toBeGreaterThan(0);

    resolveOwners([{ owner: "alex", full_name: "Alex Example", accounts: [] }]);
    await screen.findByRole("option", { name: "Alex Example" });
    // Owners are in but the saved settings are not: still no defaults.
    expect(screen.queryByText(noAccounts)).not.toBeInTheDocument();
    expect(screen.getAllByText(/loading accounts/i).length).toBeGreaterThan(0);

    resolveSettings({ monthly_savings: 400 });
    expect(await screen.findByText(noAccounts)).toBeInTheDocument();
    expect(screen.queryByText(/loading accounts/i)).not.toBeInTheDocument();
  });

  it("leaves the loading state for an empty owner list", async () => {
    mockGetOwners.mockResolvedValue([]);
    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    expect(
      await screen.findByText(/no accounts found for this account holder yet/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/loading accounts/i)).not.toBeInTheDocument();
  });

  const alexOwner = { owner: "alex", full_name: "Alex Example", accounts: [] };
  const timeout = () => new Error("Request timed out after 30s");

  it.each([
    [
      "the owner list",
      () => mockGetOwners.mockRejectedValueOnce(timeout()),
    ],
    [
      "the saved settings",
      () => mockGetPensionSettings.mockRejectedValueOnce(timeout()),
    ],
  ])(
    "shows no figures and a Retry when %s cannot be read (#12124)",
    async (_name, arrange) => {
      mockGetOwners.mockResolvedValue([alexOwner]);
      mockGetPensionSettings.mockResolvedValue({ monthly_savings: 400 });
      arrange();
      const user = userEvent.setup();
      const { default: PensionForecast } = await import(
        "@/pages/PensionForecast"
      );
      renderWithI18n(<PensionForecast />);

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(/couldn't be loaded/i);
      expect(alert).toHaveTextContent(/nothing has been changed/i);
      expect(document.body.textContent).not.toMatch(/£\d|https?:/);
      expect(screen.queryByText(/no accounts found/i)).toBeNull();
      expect(mockGetPensionForecast).not.toHaveBeenCalled();

      await user.click(within(alert).getByRole("button", { name: "Retry" }));

      expect(
        await screen.findByRole("slider", {
          name: /monthly pension contribution/i,
        }),
      ).toHaveValue("400");
      // The run that was waiting on the saved inputs now happens.
      await waitFor(() => expect(mockGetPensionForecast).toHaveBeenCalled());
      expect(mockPutPensionSettings).not.toHaveBeenCalled();
    },
  );

  it("lets the owner plan alone when the partner cannot be read", async () => {
    mockGetOwners.mockResolvedValue([
      alexOwner,
      { owner: "sam", full_name: "Sam Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockImplementation(async (owner: string) => {
      if (owner === "sam") throw timeout();
      return { partner: "sam" };
    });
    const user = userEvent.setup();
    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    await user.click(
      await screen.findByRole("button", { name: "Plan without a partner" }),
    );

    expect(
      await screen.findByRole("slider", { name: /monthly pension contribution/i }),
    ).toBeInTheDocument();
  });

  it("labels the header contributions as defaults when none are saved", async () => {
    mockGetOwners.mockResolvedValue([alexOwner]);
    mockGetPensionSettings.mockResolvedValue({ monthly_savings: 400 });
    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    await readyForecastButton();

    // Only the employer figure is a default here.
    expect(screen.getAllByText(/default figure, not saved yet/i)).toHaveLength(1);
  });

  it("saves only the settings the user has changed", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockResolvedValue({ death_age: 95 });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    await screen.findByDisplayValue("95");
    fireEvent.change(screen.getByLabelText(/monthly pension contribution/i), {
      target: { value: "500" },
    });

    await waitFor(() =>
      expect(mockPutPensionSettings).toHaveBeenCalledWith("alex", {
        death_age: 95,
        monthly_savings: 500,
      }),
    );
  });

  it("saves the date contributions started (#12049)", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockResolvedValue({ death_age: 95 });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    await screen.findByDisplayValue("95");
    fireEvent.change(screen.getByLabelText(/contributions started on/i), {
      target: { value: "2026-09-01" },
    });

    await waitFor(() =>
      expect(mockPutPensionSettings).toHaveBeenCalledWith("alex", {
        death_age: 95,
        contribution_start_date: "2026-09-01",
      }),
    );
  });

  it("saves a pending change when the page is left straight away", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockResolvedValue({ death_age: 95 });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    const view = renderWithI18n(<PensionForecast />);

    const input = await screen.findByDisplayValue("95");
    fireEvent.change(input, { target: { value: "99" } });
    view.unmount();

    await waitFor(() =>
      expect(mockPutPensionSettings).toHaveBeenCalledWith("alex", {
        death_age: 99,
      }),
    );
  });

  it("never overwrites saved settings that failed to load", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockRejectedValue(new Error("boom"));

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    const view = renderWithI18n(<PensionForecast />);

    await screen.findByRole("button", { name: "Retry" });
    expect(screen.queryByLabelText(/monthly pension contribution/i)).toBeNull();
    view.unmount();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockPutPensionSettings).not.toHaveBeenCalled();
  });

  it("tries a failed save again when the page is left", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockResolvedValue({ death_age: 95 });
    mockPutPensionSettings.mockRejectedValueOnce(new Error("offline"));

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    const view = renderWithI18n(<PensionForecast />);

    const input = await screen.findByDisplayValue("95");
    fireEvent.change(input, { target: { value: "99" } });
    await screen.findByText(/offline/i);
    view.unmount();

    await waitFor(() => expect(mockPutPensionSettings).toHaveBeenCalledTimes(2));
    expect(mockPutPensionSettings).toHaveBeenLastCalledWith("alex", {
      death_age: 99,
    });
  });

  it("tries again when the page is left before a save has failed", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockResolvedValue({ death_age: 95 });
    let failSave: (error: Error) => void = () => {};
    mockPutPensionSettings.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          failSave = reject;
        }),
    );

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    const view = renderWithI18n(<PensionForecast />);

    const input = await screen.findByDisplayValue("95");
    fireEvent.change(input, { target: { value: "99" } });
    await waitFor(() => expect(mockPutPensionSettings).toHaveBeenCalledTimes(1));
    view.unmount();
    failSave(new Error("offline"));

    await waitFor(() => expect(mockPutPensionSettings).toHaveBeenCalledTimes(2));
  });

  it("never saves a negative contribution for a partner over the allowance", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "beth", full_name: "Beth Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockImplementation((owner: string) =>
      Promise.resolve(
        owner === "alex" ? { partner: "beth" } : { monthly_savings: 6000 },
      ),
    );

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    const button = await screen.findByRole("button", { name: /^forecast$/i });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.change(
      await screen.findByLabelText(/beth example: employer contribution/i),
      { target: { value: "200" } },
    );

    await waitFor(() =>
      expect(mockPutPensionSettings).toHaveBeenCalledWith("beth", {
        monthly_savings: 6000,
        employer_contribution_monthly: 0,
      }),
    );
  });

  it("forecasts a partner with the retirement age the form shows by default", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "beth", full_name: "Beth Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockImplementation((owner: string) =>
      Promise.resolve(owner === "alex" ? { partner: "beth" } : {}),
    );
    mockGetPensionProfile.mockResolvedValue({
      dob: "1980-01-01",
      current_age: 46.7,
      state_pension_age: 68,
    });
    mockGetPensionForecast.mockRejectedValue(new Error("stop here"));

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    const age = await screen.findByLabelText(/beth example: retirement age/i);
    await waitFor(() => expect(age).toHaveValue(68));
    await userEvent.click(await readyForecastButton());

    expect(mockGetPensionForecast).toHaveBeenCalledWith(
      expect.objectContaining({ owner: "beth", retirementAge: 68 }),
    );
  });

  it("states the growth rate covers cash and which plan ends the results", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "beth", full_name: "Beth Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockImplementation((owner: string) =>
      Promise.resolve(owner === "alex" ? { partner: "beth" } : {}),
    );
    const person = (dob: string, lastAge: number) => ({
      forecast: [
        { age: lastAge - 1, income: 0 },
        { age: lastAge, income: 0 },
      ],
      projected_pot_gbp: 1000,
      pension_pot_gbp: 1000,
      current_age: 50,
      retirement_age: 67,
      dob,
      earliest_retirement_age: null,
    });
    mockGetPensionForecast.mockImplementation(({ owner }: { owner: string }) =>
      Promise.resolve(
        owner === "alex" ? person("1970-01-01", 89) : person("1980-01-01", 84),
      ),
    );

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    expect(await screen.findByTestId("growth-assumption-note")).toHaveTextContent(
      /whole pension pot, including any part of it held as cash/i,
    );
    await screen.findByLabelText(/beth example: retirement age/i);
    await userEvent.click(await readyForecastButton());

    // 1970 + 89 = 2059 is earlier than 1980 + 84 = 2064, so Beth ends it.
    const note = await screen.findByTestId("plan-end-note");
    expect(note).toHaveTextContent(/run to 2064/);
    expect(note).toHaveTextContent(/Beth Example/);
    expect(note).toHaveTextContent(/age 84/);
    expect(note).toHaveTextContent(/year before their .Plan until age. of 85/);
  });

  describe("plan-end note edge cases", () => {
    const person = (dob: string, lastAge: number) => ({
      forecast: [{ age: lastAge, income: 0 }],
      projected_pot_gbp: 1000,
      pension_pot_gbp: 1000,
      current_age: 50,
      retirement_age: 67,
      dob,
      earliest_retirement_age: null,
    });
    const run = async (dobs: Record<string, [string, number]>) => {
      mockGetOwners.mockResolvedValue([
        { owner: "alex", full_name: "Alex Example", accounts: [] },
        { owner: "beth", full_name: "Beth Example", accounts: [] },
      ]);
      mockGetPensionSettings.mockImplementation((owner: string) =>
        Promise.resolve(owner === "alex" ? { partner: "beth" } : {}),
      );
      mockGetPensionForecast.mockImplementation(({ owner }: { owner: string }) =>
        Promise.resolve(person(...dobs[owner])),
      );
      const { default: PensionForecast } = await import("@/pages/PensionForecast");
      renderWithI18n(<PensionForecast />);
      await screen.findByLabelText(/beth example: retirement age/i);
      await userEvent.click(await readyForecastButton());
    };

    it("names the earlier-born person when two plans end in the same year", async () => {
      await run({ alex: ["1970-01-01", 90], beth: ["1975-01-01", 85] });
      const note = await screen.findByTestId("plan-end-note");
      expect(note).toHaveTextContent(/run to 2060/);
      expect(note).toHaveTextContent(/Alex Example/);
    });

    it("skips a person whose date of birth is unusable", async () => {
      await run({ alex: ["", 95], beth: ["1980-01-01", 84] });
      const note = await screen.findByTestId("plan-end-note");
      expect(note).toHaveTextContent(/run to 2064/);
      expect(note).toHaveTextContent(/Beth Example/);
    });
  });

  it("saves a pending change to the owner it was made for when switching", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "beth", full_name: "Beth Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockImplementation((owner: string) =>
      Promise.resolve({ death_age: owner === "alex" ? 95 : 85 }),
    );

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    fireEvent.change(await screen.findByDisplayValue("95"), {
      target: { value: "99" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: /^account holder$/i }), {
      target: { value: "beth" },
    });

    await screen.findByDisplayValue("85");
    expect(mockPutPensionSettings.mock.calls).toEqual([
      ["alex", { death_age: 99 }],
    ]);
  });

  it("takes pension contributions as a percentage of salary", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionForecast.mockRejectedValue(new Error("stop here"));

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    const button = await readyForecastButton();

    const choose = (label: RegExp, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    choose(/how your own contribution is entered/i, "percent");
    // No salary yet, so there is nothing to take 5% of.
    expect(button).toBeDisabled();
    choose(/gross salary/i, "60000");
    choose(/own contribution \(% of salary\)/i, "10");
    choose(/how the employer's contribution is entered/i, "percent");
    choose(/employer's contribution \(% of salary\)/i, "6");

    await waitFor(() => expect(button).toBeEnabled());
    expect(screen.getByText(/£500\.00 a month\./)).toBeInTheDocument();
    await userEvent.click(button);

    expect(mockGetPensionForecast).toHaveBeenCalledWith(
      expect.objectContaining({ contributionMonthly: 800 }),
    );
    await waitFor(() =>
      expect(mockPutPensionSettings).toHaveBeenLastCalledWith("alex", {
        savings_basis: "percent",
        savings_percent: 10,
        employer_basis: "percent",
        employer_percent: 6,
        current_salary_annual: 60000,
      }),
    );
  });

  it("totals monthly and yearly budget lines into monthly expenses", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    await readyForecastButton();

    const type = (label: RegExp, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const add = () =>
      userEvent.click(screen.getByRole("button", { name: /add expense/i }));
    type(/expense name/i, "Rent");
    type(/expense cost/i, "1200");
    await add();
    type(/expense name/i, "Insurance");
    type(/expense cost/i, "600");
    type(/how often it is paid/i, "yearly");
    await add();

    const total = screen.getByLabelText(/current household expenses/i);
    expect(total).toHaveValue(1250);
    expect(total).toHaveAttribute("readonly");
    type(/cost of rent/i, "1000");
    expect(total).toHaveValue(1050);
    await userEvent.click(
      screen.getByRole("button", { name: /remove insurance/i }),
    );
    expect(total).toHaveValue(1000);

    await waitFor(() =>
      expect(mockPutPensionSettings).toHaveBeenLastCalledWith("alex", {
        expense_items: [{ label: "Rent", amount: 1000, frequency: "monthly" }],
      }),
    );
  });

  it("keeps one household budget for both people", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "beth", full_name: "Beth Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockImplementation(async (owner: string) =>
      owner === "alex"
        ? { partner: "beth" }
        : { current_expenses_monthly: 1800 },
    );

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    // Only beth has a figure saved, so that is the household's. The retirement
    // slider starts from it too, so find the budget field by its label.
    const total = await screen.findByLabelText(/current household expenses/i);
    await waitFor(() => expect(total).toHaveValue(1800));
    fireEvent.change(total, { target: { value: "2500" } });

    await waitFor(() => {
      expect(mockPutPensionSettings).toHaveBeenCalledWith("alex", {
        partner: "beth",
        current_expenses_monthly: 2500,
      });
      expect(mockPutPensionSettings).toHaveBeenCalledWith("beth", {
        current_expenses_monthly: 2500,
      });
    });
  });

  it("clears the household budget for both, without reviving either copy", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "beth", full_name: "Beth Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockImplementation(async (owner: string) =>
      owner === "alex"
        ? { partner: "beth", current_expenses_monthly: 1000 }
        : { current_expenses_monthly: 1800 },
    );

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    const total = await screen.findByLabelText(
      /current household expenses/i
    );
    await waitFor(() => expect(total).toHaveValue(1000));
    await waitFor(() => expect(total).toBeEnabled());
    fireEvent.change(total, { target: { value: "" } });

    expect(total).toHaveValue(null);
    await waitFor(() => {
      for (const owner of ["alex", "beth"]) {
        const [, saved] = mockPutPensionSettings.mock.calls
          .filter(([id]) => id === owner)
          .at(-1)!;
        expect(saved.current_expenses_monthly).toBeUndefined();
      }
    });
  });

  it("locks saved budget lines until the partner's settings have loaded", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "beth", full_name: "Beth Example", accounts: [] },
    ]);
    let loadPartner: (settings: object) => void = () => {};
    mockGetPensionSettings.mockImplementation((owner: string) =>
      owner === "alex"
        ? Promise.resolve({
            partner: "beth",
            expense_items: [
              { label: "Rent", amount: 1000, frequency: "monthly" },
            ],
          })
        : new Promise((resolve) => {
            loadPartner = resolve;
          }),
    );

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    const cost = await screen.findByLabelText(/cost of rent/i);
    const frequency = screen.getByLabelText(/how often rent is paid/i);
    const remove = screen.getByRole("button", { name: /remove rent/i });
    for (const control of [cost, frequency, remove]) {
      expect(control).toBeDisabled();
    }

    await waitFor(() =>
      expect(mockGetPensionSettings).toHaveBeenCalledWith("beth"),
    );
    loadPartner({});
    // The row is redrawn once loading ends, so look its controls up again.
    await waitFor(() =>
      expect(screen.getByLabelText(/cost of rent/i)).toBeEnabled(),
    );
    expect(screen.getByLabelText(/how often rent is paid/i)).toBeEnabled();
    expect(
      screen.getByRole("button", { name: /remove rent/i }),
    ).toBeEnabled();
  });

  it("redraws line costs when the partner's budget replaces zero lines", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "beth", full_name: "Beth Example", accounts: [] },
    ]);
    const rent = (amount: number) => [
      { label: "Rent", amount, frequency: "monthly" },
    ];
    let loadPartner: (settings: object) => void = () => {};
    mockGetPensionSettings.mockImplementation((owner: string) =>
      owner === "alex"
        ? Promise.resolve({ partner: "beth", expense_items: rent(0) })
        : new Promise((resolve) => {
            loadPartner = resolve;
          }),
    );

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    expect(await screen.findByLabelText(/cost of rent/i)).toHaveValue(0);
    await waitFor(() =>
      expect(mockGetPensionSettings).toHaveBeenCalledWith("beth"),
    );
    loadPartner({ expense_items: rent(700) });

    await waitFor(() =>
      expect(screen.getByLabelText(/cost of rent/i)).toHaveValue(700),
    );
  });

  it("plans alone unless a partner is chosen, and saves the choice", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "beth", full_name: "Beth Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockResolvedValue({ death_age: 95 });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    await screen.findByDisplayValue("95");
    const partner = screen.getByLabelText(/plan together with/i);
    expect(partner).toHaveValue("");
    expect(screen.queryByLabelText(/beth example: retirement age/i)).toBeNull();

    await userEvent.selectOptions(partner, "beth");

    expect(
      screen.getByLabelText(/beth example: retirement age/i),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(mockPutPensionSettings).toHaveBeenCalledWith("alex", {
        death_age: 95,
        partner: "beth",
      }),
    );
  });

  it("forecasts both people with their own retirement ages and shows a combined cashflow", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "beth", full_name: "Beth Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockImplementation(async (owner: string) =>
      owner === "alex"
        ? { retirement_age: 60, partner: "beth" }
        : { retirement_age: 62, monthly_savings: 500 },
    );
    mockGetPensionForecast.mockImplementation(
      async ({ retirementAge }: { retirementAge: number }) => ({
        forecast: [{ age: 70, income: 10000 }],
        projected_pot_gbp: 100000,
        pension_pot_gbp: 0,
        current_age: 50,
        retirement_age: retirementAge,
        dob: "1976-03-01",
        earliest_retirement_age: null,
        retirement_income_breakdown: { defined_contribution_annual: 5000 },
      }),
    );

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    await screen.findByDisplayValue("62");
    await userEvent.click(await readyForecastButton());

    await screen.findByRole("table", { name: /combined cashflow/i });
    expect(mockGetPensionForecast).toHaveBeenCalledWith(
      expect.objectContaining({ owner: "alex", retirementAge: 60 }),
    );
    expect(mockGetPensionForecast).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: "beth",
        retirementAge: 62,
        contributionMonthly: 650,
      }),
    );
    expect(screen.getByText(/beth example retires at 62 \(march 2038\)/i)).toBeInTheDocument();
    expect(screen.getByText(/combined projected pots: £200,000$/i)).toBeInTheDocument();
    // 2046: both aged 70, each with £10,000 + £5,000 less £236 tax, against
    // £24,000 spending.
    expect(screen.getByText(/combined income after tax is £24,000 a year, £0 above/i)).toBeInTheDocument();
  });

  it("lists both people's key dates on a timeline (#12081)", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "beth", full_name: "Beth Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockImplementation(async (owner: string) =>
      owner === "alex"
        ? { retirement_age: 60, partner: "beth" }
        : { retirement_age: 62 },
    );
    mockGetPensionForecast.mockImplementation(
      async ({ retirementAge }: { retirementAge: number }) => ({
        forecast: [{ age: 70, income: 10000 }],
        projected_pot_gbp: 100000,
        pension_pot_gbp: 0,
        current_age: 50,
        retirement_age: retirementAge,
        dob: "1976-03-01",
        pension_access_date: "2033-03-01",
        state_pension_date: "2043-03-01",
        earliest_retirement_age: null,
      }),
    );

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    const timeline = await screen.findByRole("region", {
      name: /key dates in this plan/i,
    });
    expect(
      within(timeline).getByText("Alex Example · Age 60"),
    ).toBeInTheDocument();
    expect(
      within(timeline).getByText("Beth Example · Age 62"),
    ).toBeInTheDocument();
  });

  it("does not forecast until the partner's saved settings have loaded", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "beth", full_name: "Beth Example", accounts: [] },
    ]);
    let loadPartner: (settings: object) => void = () => {};
    mockGetPensionSettings.mockImplementation((owner: string) =>
      owner === "alex"
        ? Promise.resolve({ partner: "beth" })
        : new Promise((resolve) => {
            loadPartner = resolve;
          }),
    );
    mockGetPensionForecast.mockRejectedValue(new Error("stop here"));

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    await screen.findByLabelText(/beth example: retirement age/i);
    const button = screen.getByRole("button", { name: /^forecast$/i });
    expect(button).toBeDisabled();
    fireEvent.submit(document.querySelector("form")!);
    expect(mockGetPensionForecast).not.toHaveBeenCalled();

    await waitFor(() =>
      expect(mockGetPensionSettings).toHaveBeenCalledWith("beth"),
    );
    loadPartner({ retirement_age: 62 });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);

    expect(mockGetPensionForecast).toHaveBeenCalledWith(
      expect.objectContaining({ owner: "beth", retirementAge: 62 }),
    );
  });

  it("saves salary, expenses and a lump sum, and shows them in a cashflow", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionForecast.mockResolvedValue({
      forecast: [
        { age: 50, income: 0 },
        { age: 51, income: 0 },
      ],
      projected_pot_gbp: 0,
      pension_pot_gbp: 0,
      current_age: 50,
      retirement_age: 67,
      dob: "1976-03-01",
      earliest_retirement_age: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    const button = await readyForecastButton();

    const type = (label: RegExp, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    type(/gross salary/i, "40000");
    // Default £250 a month pension, taken by net pay.
    expect(screen.getByText(/take-home: £29,919\.60 a year/i)).toBeInTheDocument();
    type(/current household expenses/i, "2000");
    type(/lump sum year/i, "2027");
    type(/lump sum amount/i, "50000");
    type(/lump sum description/i, "inheritance");
    await userEvent.click(screen.getByRole("button", { name: /add lump sum/i }));

    await waitFor(() =>
      expect(mockPutPensionSettings).toHaveBeenLastCalledWith("alex", {
        current_salary_annual: 40000,
        current_expenses_monthly: 2000,
        lump_sums: [{ year: 2027, amount: 50000, label: "inheritance" }],
      }),
    );
    await userEvent.click(button);

    const table = await screen.findByRole("table", { name: /^cashflow$/i });
    await userEvent.click(
      screen.getByRole("button", { name: /show all columns/i }),
    );
    const rows = within(table).getAllByRole("row");
    // 2026: £29,919.60 - £24,000, for the rest of this year only (#11568).
    // 2027 adds the £50,000 lump sum to a whole year.
    const gbp = (value: number) =>
      new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: "GBP",
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
      }).format(value);
    const today = new Date();
    const yearStart = new Date(2026, 0, 1).getTime();
    const yearEnd = new Date(2027, 0, 1).getTime();
    // Whole days, as the table counts them, so daylight saving cannot skew it.
    const days = (start: number, end: number) =>
      Math.round((end - start) / 86_400_000);
    const rest =
      days(new Date(2026, today.getMonth(), today.getDate()).getTime(), yearEnd) /
      days(yearStart, yearEnd);
    const net2026 = 29919.6 * rest - 24000 * rest;
    expect(rows[1]).toHaveTextContent(gbp(net2026));
    expect(rows[2]).toHaveTextContent(gbp(55919.6));
    expect(rows[2]).toHaveTextContent(gbp(net2026 + 55919.6));
  });

  it("links to the savings verdict from above the settings once there are results (#11961)", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockResolvedValue({ current_expenses_monthly: 2000 });
    let resolveForecast!: (value: unknown) => void;
    mockGetPensionForecast.mockReturnValue(
      new Promise((resolve) => (resolveForecast = resolve)),
    );
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      const { default: PensionForecast } = await import("@/pages/PensionForecast");
      renderWithI18n(<PensionForecast />);
      await waitFor(() => expect(mockGetPensionForecast).toHaveBeenCalled());
      expect(screen.queryByTestId("jump-to-verdict")).not.toBeInTheDocument();

      resolveForecast({
        forecast: [{ age: 70, income: 10000 }],
        projected_pot_gbp: 100000,
        pension_pot_gbp: 0,
        current_age: 50,
        retirement_age: 60,
        dob: "1976-03-01",
        earliest_retirement_age: null,
      });

      const jump = await screen.findByTestId("jump-to-verdict");
      const verdict = await screen.findByTestId("savings-verdict");
      expect(
        jump.compareDocumentPosition(screen.getByLabelText(/^retirement age$/i)) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      await userEvent.click(jump);
      expect(scrolled).toEqual([verdict]);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  describe("snapshot breakdown and runway", () => {
    const acct = (account_type: string, value_estimate_gbp: number, holdings: unknown[] = []) => ({
      account_type,
      currency: "GBP",
      value_estimate_gbp,
      holdings,
    });
    const arrange = async (owners: unknown[], settings: Record<string, unknown>) => {
      mockGetOwners.mockResolvedValue(owners);
      mockGetPensionSettings.mockImplementation(async (owner: string) =>
        owner === "alex" ? settings : {},
      );
      const { default: PensionForecast } = await import("@/pages/PensionForecast");
      renderWithI18n(<PensionForecast />);
    };

    const tile = async () =>
      (await screen.findAllByText("Non-pension savings"))[0].parentElement as HTMLElement;
    const person = (id: string, name: string, accounts: string[]) => ({
      owner: id,
      full_name: name,
      accounts,
    });
    const couple = [
      person("alex", "Alex Example", ["isa", "sipp"]),
      person("beth", "Beth Example", ["savings", "sipp"]),
    ];
    const coupleAccounts = (owner: string) =>
      owner === "alex"
        ? [acct("isa", 2000), acct("sipp", 10000)]
        : [acct("savings", 8000), acct("sipp", 4000)];

    it("shows one person's breakdown, grand total and both runways", async () => {
      mockGetPortfolio.mockResolvedValue({
        owner: "alex",
        accounts: [
          acct("isa", 6000),
          acct("savings", 3000),
          acct("sipp", 90000),
          acct("nhs-db-pension", 777),
        ],
      });
      await arrange(
        [person("alex", "Alex Example", ["isa", "savings", "sipp", "nhs-db-pension"])],
        { current_expenses_monthly: 1500 },
      );
      expect(within(await tile()).getByText("£9,000.00")).toBeInTheDocument();
      const breakdown = screen.getByRole("region", { name: "Alex Example" });
      expect(breakdown).toHaveTextContent("ISA£6,000.00");
      expect(breakdown).not.toHaveTextContent("£777");
      expect(screen.getByText("£99,000.00")).toBeInTheDocument();
      expect(screen.getByText("6 months")).toBeInTheDocument();
      expect(screen.getByText("66 months (5 years 6 months)")).toBeInTheDocument();
      expect(screen.getByText(/no growth, tax or income/)).toHaveTextContent("£1,500.00");
    });

    it("totals both people when a partner is chosen", async () => {
      // The forecast now runs on load and its own pot wins once it arrives
      // (#11869); hold it back to check the accounts' totals.
      mockGetPensionForecast.mockReturnValue(new Promise(() => {}));
      mockGetPortfolio.mockImplementation(async (owner: string) => ({
        owner,
        accounts: coupleAccounts(owner),
      }));
      await arrange(couple, { partner: "beth", current_expenses_monthly: 1000 });
      await screen.findByRole("region", { name: "Beth Example" });
      await screen.findByText("£24,000.00");
      const savings = await tile();
      expect(within(savings).getByText("£10,000.00")).toBeInTheDocument();
      expect(savings).toHaveTextContent("Alex Example + Beth Example");
      expect(screen.getByText("Current pension pot").parentElement).toHaveTextContent("£14,000.00");
      expect(screen.getByText("£24,000.00")).toBeInTheDocument();
      expect(screen.getByRole("region", { name: "Beth Example" })).toHaveTextContent("£8,000.00");
      expect(screen.getByText("10 months")).toBeInTheDocument();
      expect(screen.getByText("24 months (2 years 0 months)")).toBeInTheDocument();
      expect(screen.getByText("Beth Example: Savings")).toBeInTheDocument();
      // Each name links to that person's account, partner's included.
      expect(screen.getByRole("link", { name: "Beth Example: Savings" })).toHaveAttribute(
        "href",
        expect.stringMatching(/^\/accounts\?owner=beth&account=/),
      );
      const beth = screen.getByRole("region", { name: "Beth Example" });
      for (const link of within(beth).getAllByRole("link")) {
        expect(link.getAttribute("href")).toMatch(/^\/accounts\?owner=beth&account=/);
      }
    });

    it("shows no household total when the partner's accounts cannot be read", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      mockGetPortfolio.mockImplementation(async (owner: string) => {
        if (owner === "beth") throw new Error("boom");
        return { owner, accounts: coupleAccounts(owner) };
      });
      await arrange(couple, { partner: "beth", current_expenses_monthly: 1000 });
      expect(await screen.findByText(/Could not load accounts for Beth Example/)).toBeInTheDocument();
      expect(screen.queryByText(/Grand total/)).not.toBeInTheDocument();
      expect(screen.queryByText("Runway")).not.toBeInTheDocument();
      expect(screen.getByText("Current pension pot").parentElement).not.toHaveTextContent("£");

      // Retry reads the portfolio again and restores the household figures.
      mockGetPortfolio.mockImplementation(async (owner: string) => ({
        owner,
        accounts: coupleAccounts(owner),
      }));
      await userEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(await screen.findByText("Runway")).toBeInTheDocument();
    });

    it.each([{}, { current_expenses_monthly: 0 }])(
      "asks for a budget instead of dividing by %o",
      async (settings) => {
        mockGetPortfolio.mockResolvedValue({ owner: "alex", accounts: [acct("isa", 10)] });
        await arrange([person("alex", "Alex Example", ["isa"])], settings);
        expect(await screen.findByText(/Enter monthly spending/)).toBeInTheDocument();
      },
    );

    it("says the totals are partial when an account has unpriced cash", async () => {
      mockGetPortfolio.mockResolvedValue({
        owner: "alex",
        accounts: [
          acct("sipp", 100, [{ ticker: "CASH.USD", units: 50, market_value_gbp: null }]),
        ],
      });
      await arrange([person("alex", "Alex Example", ["sipp"])], {
        current_expenses_monthly: 10,
      });
      expect(await screen.findByText(/Partial totals/)).toHaveTextContent("Alex Example: SIPP");
      expect(screen.getByText("Current pension pot (partial)")).toBeInTheDocument();
      expect(screen.getByText("Grand total (pensions and savings) (partial)")).toBeInTheDocument();
      expect(screen.getByText("Non-pension savings only (partial)")).toBeInTheDocument();
    });

    it("divides the runway by lines being paid this year (#12013)", async () => {
      mockGetPortfolio.mockResolvedValue({ owner: "alex", accounts: [acct("isa", 6000)] });
      await arrange([person("alex", "Alex Example", ["isa"])], {
        expense_items: [
          { label: "Food", amount: 600.25, frequency: "monthly" },
          {
            label: "School",
            amount: 400,
            frequency: "monthly",
            start_year: new Date().getFullYear() + 1,
          },
        ],
      });
      expect(await screen.findByText(/no growth, tax or income/)).toHaveTextContent(
        "current monthly spending of £600.25",
      );
      // No pension pot, so both runways read the same.
      expect(screen.getAllByText("9 months")).toHaveLength(2);
      // The all-lines total keeps its pennies rather than rounding to a pound.
      expect(screen.getByText(/added together \(£1,000\.25 a month\)/)).toBeInTheDocument();
    });

    it("has no savings tile when there are no other accounts", async () => {
      mockGetPortfolio.mockResolvedValue({ owner: "alex", accounts: [acct("sipp", 10)] });
      await arrange([person("alex", "Alex Example", ["sipp"])], {});
      await screen.findByText(/Grand total/);
      expect(screen.getAllByText("Non-pension savings")).toHaveLength(1);
    });
  });

  it("starts the savings balance from both people's ISAs", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "beth", full_name: "Beth Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockImplementation(async (owner: string) =>
      owner === "alex" ? { partner: "beth" } : {},
    );
    const account = (account_type: string, value_estimate_gbp: number) => ({
      account_type,
      currency: "GBP",
      value_estimate_gbp,
      holdings: [],
    });
    mockGetPortfolio.mockImplementation(async (owner: string) => ({
      owner,
      accounts:
        owner === "alex"
          ? [account("isa", 20000), account("sipp", 90000)]
          : [account("stocks-isa", 5000), account("jisa", 700)],
    }));
    mockGetPensionForecast.mockResolvedValue({
      forecast: [{ age: 50, income: 0 }],
      projected_pot_gbp: 0,
      pension_pot_gbp: 0,
      current_age: 50,
      retirement_age: 67,
      dob: "1976-03-01",
      earliest_retirement_age: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    await screen.findByLabelText(/beth example: retirement age/i);
    await userEvent.click(await readyForecastButton());

    expect(
      await screen.findByText(/savings balance starts from £25,000\.00/i),
    ).toBeInTheDocument();
  });

  it("says so when ISAs cannot be read, and still forecasts", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPortfolio.mockRejectedValue(new Error("portfolio down"));
    mockGetPensionForecast.mockResolvedValue({
      forecast: [{ age: 50, income: 0 }],
      projected_pot_gbp: 0,
      pension_pot_gbp: 0,
      current_age: 50,
      retirement_age: 67,
      dob: "1976-03-01",
      earliest_retirement_age: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    await userEvent.click(await readyForecastButton());

    expect(
      await screen.findByText(/isas could not be read.*portfolio down/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("table", { name: /^cashflow$/i }),
    ).toBeInTheDocument();
  });

  it("saves several defined benefit pensions and forecasts with them", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionForecast.mockRejectedValue(new Error("stop here"));

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    const button = await readyForecastButton();

    const type = (label: RegExp, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    for (const [name, income, age] of [
      ["Old scheme", "9000", "60"],
      ["New scheme", "4000", "67"],
    ]) {
      type(/scheme name/i, name);
      type(/scheme pension/i, income);
      type(/scheme paid from age/i, age);
      await userEvent.click(screen.getByRole("button", { name: /add scheme/i }));
    }

    expect(
      screen.getByText("Old scheme: £9,000.00 a year from age 60"),
    ).toBeInTheDocument();
    const schemes = [
      { name: "Old scheme", annual_income_gbp: 9000, normal_retirement_age: 60 },
      { name: "New scheme", annual_income_gbp: 4000, normal_retirement_age: 67 },
    ];
    await waitFor(() =>
      expect(mockPutPensionSettings).toHaveBeenLastCalledWith("alex", {
        db_pensions: schemes,
      }),
    );
    await userEvent.click(button);
    expect(mockGetPensionForecast).toHaveBeenCalledWith(
      expect.objectContaining({ dbPensions: schemes }),
    );
  });

  it("does not forecast when the partner's saved settings cannot be read", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "beth", full_name: "Beth Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockImplementation((owner: string) =>
      owner === "alex"
        ? Promise.resolve({ partner: "beth" })
        : Promise.reject(new Error("unreadable")),
    );

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    expect(
      await screen.findByText(/beth example: unreadable/i),
    ).toBeInTheDocument();
    // No form, so no figures and nothing to submit (#12124).
    expect(document.querySelector("form")).toBeNull();
    expect(mockGetPensionForecast).not.toHaveBeenCalled();
  });

  it("renders owner selector", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionForecast.mockResolvedValue({
      forecast: [],
      projected_pot_gbp: 0,
      pension_pot_gbp: 0,
      current_age: 30,
      retirement_age: 65,
      dob: "1990-01-01",
      earliest_retirement_age: null,
      retirement_income_breakdown: null,
      retirement_income_total_annual: null,
      desired_income_annual: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const form = document.querySelector("form")!;
    const ownerSelect = await within(form).findByLabelText(/account holder/i);
    expect(ownerSelect).toBeInTheDocument();
    const selects = await screen.findAllByLabelText(/account holder/i, {
      selector: 'select',
    });
    expect(selects[0]).toBeInTheDocument();
  });

  it("shows calendar age from the DOB rather than rounding the fractional age", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    // 2013-03-11 -> 2026-10-06 is 13.57 years; Math.round showed 14.
    mockGetPensionForecast.mockResolvedValue({
      forecast: [],
      projected_pot_gbp: 0,
      pension_pot_gbp: 0,
      current_age: 13.5715263518,
      retirement_age: 68,
      dob: "2013-03-11",
      earliest_retirement_age: null,
      retirement_income_breakdown: null,
      retirement_income_total_annual: null,
      desired_income_annual: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const btn = await readyForecastButton();
    await userEvent.click(btn);

    await screen.findByText(/birth date: 2013-03-11/i);
    expect(screen.getByText("Current age: 13")).toBeInTheDocument();
    expect(screen.queryByText("Current age: 14")).not.toBeInTheDocument();
    // The "Age now" field must agree with the "Current age" line.
    expect(
      document.querySelector('[aria-labelledby="age-now-label"]'),
    ).toHaveTextContent(/^13$/);
  });

  it("shows no age rather than the fractional API age when the DOB is malformed", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    // Displayed ages come from the DOB only (#9521): flooring the API's
    // days / 365.25 age would be a day late on birthdays (#9526).
    mockGetPensionForecast.mockResolvedValue({
      forecast: [],
      projected_pot_gbp: 0,
      pension_pot_gbp: 0,
      current_age: 42.7,
      retirement_age: 67,
      dob: "not-a-date",
      earliest_retirement_age: null,
      retirement_income_breakdown: null,
      retirement_income_total_annual: null,
      desired_income_annual: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const btn = await readyForecastButton();
    await userEvent.click(btn);

    await screen.findByText("Planned retirement age: 67");
    expect(
      document.querySelector('[aria-labelledby="age-now-label"]'),
    ).toHaveTextContent(/^—$/);
    expect(screen.queryByText(/current age:/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/42\.7/)).not.toBeInTheDocument();
    // With no known age, the retirement-age input keeps its default floor.
    expect(screen.getByLabelText(/^retirement age$/i)).toHaveAttribute("min", "40");
    // Focus ring uses a dedicated token that contrasts in both themes, not the
    // --surface-muted-bg fill (near-invisible on dark cards) (#11189).
    expect(screen.getByLabelText(/^retirement age$/i)).toHaveClass(
      "focus:ring-[var(--focus-ring-color)]",
    );
    expect(screen.getByLabelText(/^retirement age$/i)).not.toHaveClass(
      "focus:ring-[var(--surface-muted-bg)]",
    );
  });

  it("shows a whole-number current age, never the raw fractional value", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionForecast.mockResolvedValue({
      forecast: [],
      projected_pot_gbp: 0,
      pension_pot_gbp: 0,
      current_age: 42.3716632443,
      retirement_age: 67,
      dob: "1984-01-15",
      earliest_retirement_age: null,
      retirement_income_breakdown: null,
      retirement_income_total_annual: null,
      desired_income_annual: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const btn = await readyForecastButton();
    await userEvent.click(btn);

    await screen.findByText(/birth date: 1984-01-15/i);
    expect(screen.getByText("Current age: 42")).toBeInTheDocument();
    expect(
      screen.queryByText(/42\.3716632443/),
    ).not.toBeInTheDocument();
  });

  it("submits with selected owner", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "beth", full_name: "Beth Example", accounts: [] },
    ]);
    mockGetPensionForecast.mockResolvedValue({
      forecast: [],
      // Twenty times the £2,000 draw, as the forecast projects it.
      projected_pot_gbp: 40000,
      pension_pot_gbp: 123,
      current_age: 30,
      retirement_age: 65,
      dob: "1990-01-01",
      earliest_retirement_age: 64,
      retirement_income_breakdown: {
        state_pension_annual: 9000,
        defined_benefit_annual: 4000,
        defined_contribution_annual: 2000,
      },
      retirement_income_total_annual: 15000,
      desired_income_annual: 14000,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    await screen.findAllByText("Beth Example");
    const form = document.querySelector("form")!;
    const ownerSelect = await within(form).findByLabelText(/account holder/i);
    await userEvent.selectOptions(ownerSelect, "beth");
    expect(routeState.setSelectedOwner).toHaveBeenCalledWith("beth");

    const nowPanel = screen.getByRole("region", {
      name: /adjust the plan to match your life today/i,
    });
    const nowWithin = within(nowPanel);
    const careerPath = nowWithin.getByLabelText(/investment growth/i) as HTMLInputElement;
    expect(careerPath).toHaveAttribute("aria-valuetext", "Balanced");
    fireEvent.change(careerPath, { target: { value: "2" } });
    expect(careerPath).toHaveAttribute("aria-valuetext", "Higher risk");

    fireEvent.change(ownerSelect, { target: { value: "beth" } });
    const monthlySavings = nowWithin.getByLabelText(/monthly pension contribution/i);
    fireEvent.change(monthlySavings, { target: { value: "100" } });

    const monthlySpending = nowWithin.getByLabelText(
      /monthly spending in retirement/i,
    );
    expect(monthlySpending).toHaveAttribute("max", "10000");
    fireEvent.change(monthlySpending, { target: { value: "3000" } });

    const btn = await readyForecastButton();
    await userEvent.click(btn);

    await vi.waitFor(() =>
      expect(mockGetPensionForecast).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: "beth",
          investmentGrowthPct: 7,
          // employee £100 + default employer £150
          contributionMonthly: 250,
          desiredIncomeAnnual: 36000,
        }),
      ),
    );
    const snapshot = screen.getByRole("region", {
      name: en.pensionForecast.header.heading,
    });
    const snapshotWithin = within(snapshot);
    expect(
      snapshotWithin.getByText(en.pensionForecast.header.pensionPot),
    ).toBeInTheDocument();
    expect(
      snapshotWithin.getByText(en.pensionForecast.header.pensionPot).parentElement,
    ).toHaveTextContent("£123.00");
    expect(
      snapshotWithin.getByText(en.pensionForecast.header.employeeContribution),
    ).toBeInTheDocument();
    expect(snapshotWithin.getByText("£100.00")).toBeInTheDocument();
    expect(
      snapshotWithin.getByText(en.pensionForecast.header.employerContribution),
    ).toBeInTheDocument();
    expect(
      snapshotWithin.getByText(
        en.pensionForecast.header.totalContribution.replace(
          "{{total}}",
          "£250.00",
        ),
      ),
    ).toBeInTheDocument();
    await screen.findByText(/birth date: 1990-01-01/i);
    const futurePanel = screen.getByRole("region", {
      name: /see what retirement could look like/i,
    });
    const futureWithin = within(futurePanel);
    expect(futureWithin.getByText(/^pension pot$/i)).toBeInTheDocument();
    expect(futureWithin.getByText("£123.00")).toBeInTheDocument();
    // projected_pot_gbp already includes the current pot (#10764). The line is
    // read on its own: the cashflow table lists the pot too (#12128).
    expect(
      futureWithin.getByText(/projected pot at 65/i).parentElement,
    ).toHaveTextContent("£40,000");
    expect(futureWithin.queryByText("£40,123")).not.toBeInTheDocument();
    await screen.findByText("Retirement income breakdown");
    // The household cashflow is shown, so the pot-only age is left to its own
    // solved figure (#12120).
    expect(
      screen.getByText(
        "You're on track: projected annual income after estimated tax of £14,614 meets your desired £14,000.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("State pension")).toBeInTheDocument();
    expect(screen.getByText("Defined benefit")).toBeInTheDocument();
    expect(screen.getByText("Defined contribution")).toBeInTheDocument();
    expect(screen.getByText("£9,000")).toBeInTheDocument();
    expect(screen.getByText("£750")).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "60%" })).toBeInTheDocument();
    expect(
      screen.getByText("Total annual income (before tax): £15,000", {
        exact: true,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Total monthly income (before tax): £1,250", {
        exact: true,
      }),
    ).toBeInTheDocument();
  });

  it("shows the API's projected pot without adding the current pot again (#10764)", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    // The backend projection starts from the current pot, so
    // projected_pot_gbp is the whole pot at retirement.
    mockGetPensionForecast.mockResolvedValue({
      forecast: [],
      projected_pot_gbp: 1807532,
      pension_pot_gbp: 773428.88,
      current_age: 51,
      retirement_age: 67,
      dob: "1975-01-01",
      earliest_retirement_age: null,
      retirement_income_breakdown: null,
      retirement_income_total_annual: null,
      desired_income_annual: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const btn = await readyForecastButton();
    await userEvent.click(btn);

    const futurePanel = screen.getByRole("region", {
      name: /see what retirement could look like/i,
    });
    const futureWithin = within(futurePanel);
    const label = await futureWithin.findByText(/projected pot at 67/i);
    expect(label.parentElement).toHaveTextContent("£1,807,532");
    expect(futureWithin.queryByText("£2,580,961")).not.toBeInTheDocument();
    // Projections are whole pounds; the pot recorded today keeps its pence.
    expect(futureWithin.getByText("£773,428.88")).toBeInTheDocument();
    expect(screen.getByTestId("figures-rounded-note")).toHaveTextContent(
      en.pensionForecast.figuresRounded,
    );
  });

  it("uses active route owner when available", async () => {
    routeState.selectedOwner = "beth";
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "beth", full_name: "Beth Example", accounts: [] },
    ]);
    mockGetPensionForecast.mockResolvedValue({
      forecast: [],
      projected_pot_gbp: 0,
      pension_pot_gbp: 0,
      current_age: 30,
      retirement_age: 65,
      dob: null,
      earliest_retirement_age: null,
      retirement_income_breakdown: null,
      retirement_income_total_annual: null,
      desired_income_annual: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const form = document.querySelector("form")!;
    const ownerSelect = await within(form).findByLabelText(/account holder/i);
    await vi.waitFor(() => expect(ownerSelect).toHaveValue("beth"));
    expect(routeState.setSelectedOwner).not.toHaveBeenCalled();
  });

  it("defaults to first available owner when no active selection", async () => {
    routeState.selectedOwner = "";
    mockGetOwners.mockResolvedValue([
      { owner: "demo", full_name: "Demo", accounts: [] },
      { owner: "carol", full_name: "Carol Example", accounts: [] },
      { owner: "zoe", full_name: "Zoe Example", accounts: [] },
    ]);
    mockGetPensionForecast.mockResolvedValue({
      forecast: [],
      projected_pot_gbp: 0,
      pension_pot_gbp: 0,
      current_age: 30,
      retirement_age: 65,
      dob: null,
      earliest_retirement_age: null,
      retirement_income_breakdown: null,
      retirement_income_total_annual: null,
      desired_income_annual: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const form = document.querySelector("form")!;
    const ownerSelect = await within(form).findByLabelText(/account holder/i);
    await vi.waitFor(() =>
      expect(routeState.setSelectedOwner).toHaveBeenCalledWith("carol"),
    );
    expect(ownerSelect).toHaveValue("carol");
  });

  it("defaults to the signed-in user's owner rather than owners[0] (#10753)", async () => {
    routeState.selectedOwner = "";
    mockGetOwners.mockResolvedValue([
      { owner: "alex", email: "alex@example.com", accounts: [] },
      { owner: "steve", email: "steve@example.com", accounts: [] },
    ]);
    const { AuthContext } = await import("@/AuthContext");
    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(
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
        <PensionForecast />
      </AuthContext.Provider>,
    );

    const form = document.querySelector("form")!;
    const ownerSelect = await within(form).findByLabelText(/account holder/i);
    await vi.waitFor(() =>
      expect(routeState.setSelectedOwner).toHaveBeenCalledWith("steve"),
    );
    expect(ownerSelect).toHaveValue("steve");
    expect(routeState.setSelectedOwner).not.toHaveBeenCalledWith("alex");
  });

  it("shows shortfall insight when desired income is not met", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionForecast.mockResolvedValue({
      forecast: [],
      // Twenty times the £1,000 draw, as the forecast projects it.
      projected_pot_gbp: 20000,
      pension_pot_gbp: 25,
      current_age: 40,
      retirement_age: 67,
      dob: "1984-01-01",
      earliest_retirement_age: null,
      retirement_income_breakdown: {
        state_pension_annual: 6000,
        defined_benefit_annual: 0,
        defined_contribution_annual: 1000,
      },
      retirement_income_total_annual: 7000,
      desired_income_annual: 12000,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const form = document.querySelector("form")!;
    const monthlySpending = within(form).getByLabelText(/monthly spending in retirement/i);
    fireEvent.change(monthlySpending, { target: { value: "1000" } });

    const btn = await readyForecastButton();
    await userEvent.click(btn);

    await screen.findByText(
      "Projected income after estimated tax leaves a shortfall of £5,000 per year (£417 per month) against your desired £12,000.",
    );
  });

  it("says the desired figure counts every budget line (#11955)", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockResolvedValue({
      expense_items: [{ label: "Rent", amount: 1000, frequency: "monthly" }],
    });
    mockGetPensionForecast.mockResolvedValue({
      forecast: [],
      projected_pot_gbp: 20000,
      pension_pot_gbp: 25,
      current_age: 40,
      retirement_age: 67,
      dob: "1984-01-01",
      earliest_retirement_age: null,
      retirement_income_total_annual: 7000,
      desired_income_annual: 12000,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    expect(
      await screen.findByText(
        "The desired figure is today's budget with every line counted; the cashflow table shows what each year costs.",
      ),
    ).toBeInTheDocument();
  });

  it("labels the earliest age without claiming the shortfall goes away (#7103)", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionForecast.mockResolvedValue({
      // Still working with no salary entered, so the household cashflow has no
      // balance to give its own age from (#12120).
      forecast: [{ age: new Date().getFullYear() - 1984, income: 0 }],
      // Twenty times the £1,000 draw, as the forecast projects it.
      projected_pot_gbp: 20000,
      pension_pot_gbp: 25,
      current_age: 40,
      retirement_age: 67,
      dob: "1984-01-01",
      earliest_retirement_age: 55,
      retirement_income_breakdown: {
        state_pension_annual: 6000,
        defined_benefit_annual: 0,
        defined_contribution_annual: 1000,
      },
      retirement_income_total_annual: 7000,
      desired_income_annual: 12000,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const form = document.querySelector("form")!;
    const monthlySpending = within(form).getByLabelText(
      /monthly spending in retirement/i,
    );
    fireEvent.change(monthlySpending, { target: { value: "1000" } });

    const btn = await readyForecastButton();
    await userEvent.click(btn);

    // This branch fires *because* projected income misses the target, so the
    // copy must not also promise the target is reached at that age.
    await screen.findByText(
      "Projected income after estimated tax leaves a shortfall of £5,000 per year (£417 per month) against your desired £12,000. The pot alone, before tax, could cover it from age 55.",
    );
  });

  // Explicit coverage for the null-retirementAge path: this is the user's
  // *first* forecast attempt, so no prior successful forecast has populated
  // `retirementAge`. The error copy must therefore omit the parenthetical
  // retirement age entirely (contrast with the "names the retirement age"
  // test below, which mocks a prior successful forecast first).
  it("shows a plain-language message when death age is not after retirement age and no prior retirement age is known", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "steve", full_name: "Steve Leonard", accounts: [] },
    ]);
    // No prior successful forecast is mocked, so `retirementAge` stays null
    // when the death-age validation error comes back.
    mockGetPensionForecast.mockRejectedValue(
      new Error("death_age must exceed retirement_age"),
    );

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const form = document.querySelector("form")!;
    const deathAge = within(form).getByLabelText(/plan until age/i);
    fireEvent.change(deathAge, { target: { value: "50" } });

    const btn = await readyForecastButton();
    await userEvent.click(btn);

    // Plain-language copy with no parenthetical retirement age, because none
    // is known yet.
    await screen.findByText(
      "Death age (50) must be after your retirement age.",
    );
    expect(
      screen.queryByText(/must be after your retirement age \(/i),
    ).not.toBeInTheDocument();
    // Raw backend field names and Error: prefixes must never leak through.
    expect(
      screen.queryByText(/death_age must exceed retirement_age/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/^Error:/)).not.toBeInTheDocument();
  });

  it("names the retirement age in the error once it is known from a prior forecast", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "steve", full_name: "Steve Leonard", accounts: [] },
    ]);
    mockGetPensionForecast.mockResolvedValueOnce({
      forecast: [],
      projected_pot_gbp: 0,
      pension_pot_gbp: 0,
      current_age: 55,
      retirement_age: 67,
      dob: "1970-01-01",
      earliest_retirement_age: null,
      retirement_income_breakdown: null,
      retirement_income_total_annual: null,
      desired_income_annual: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const form = document.querySelector("form")!;
    const btn = await readyForecastButton();
    await userEvent.click(btn);
    await screen.findByText(/birth date: 1970-01-01/i);

    mockGetPensionForecast.mockRejectedValueOnce(
      new Error("death_age must exceed retirement_age"),
    );
    const deathAge = within(form).getByLabelText(/plan until age/i);
    fireEvent.change(deathAge, { target: { value: "50" } });
    await userEvent.click(btn);

    await screen.findByText(
      "Death age (50) must be after your retirement age (67).",
    );
  });

  it("falls back to generic input guidance for an unrecognised 400", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "steve", full_name: "Steve Leonard", accounts: [] },
    ]);
    const err = Object.assign(new Error("some_unmapped_detail"), {
      status: 400,
    });
    mockGetPensionForecast.mockRejectedValue(err);

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const btn = await readyForecastButton();
    await userEvent.click(btn);

    await screen.findByText(
      "We couldn't calculate this forecast. Please check your inputs and try again.",
    );
    expect(screen.queryByText(/some_unmapped_detail/)).not.toBeInTheDocument();
  });

  it("passes a backend-outage message through instead of blaming the user's inputs", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "steve", full_name: "Steve Leonard", accounts: [] },
    ]);
    // api.ts already replaces transient-status bodies with this copy; the page
    // must not overwrite it with "check your inputs" (#7131 review follow-up).
    const err = Object.assign(
      new Error(
        "The backend service is temporarily unavailable. Please try again.",
      ),
      { status: 503 },
    );
    mockGetPensionForecast.mockRejectedValue(err);

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const btn = await readyForecastButton();
    await userEvent.click(btn);

    await screen.findByText(
      "The backend service is temporarily unavailable. Please try again.",
    );
    expect(
      screen.queryByText(/check your inputs/i),
    ).not.toBeInTheDocument();
  });

  it("surfaces employer contribution adjustments", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionForecast.mockResolvedValue({
      forecast: [],
      projected_pot_gbp: 0,
      pension_pot_gbp: 2500,
      current_age: 30,
      retirement_age: 65,
      dob: "1993-01-01",
      earliest_retirement_age: null,
      retirement_income_breakdown: null,
      retirement_income_total_annual: null,
      desired_income_annual: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const snapshot = await screen.findByRole("region", {
      name: en.pensionForecast.header.heading,
    });
    expect(snapshot).toBeInTheDocument();
    expect(
      await within(snapshot).findByText(en.pensionForecast.header.noLinkedPots),
    ).toBeInTheDocument();
    const employerSlider = screen.getByLabelText(
      en.pensionForecast.employerContributionLabel,
    );
    fireEvent.change(employerSlider, { target: { value: "400" } });
    expect(
      within(snapshot).getByText(
        en.pensionForecast.header.totalContribution.replace(
          "{{total}}",
          "£650.00",
        ),
      ),
    ).toBeInTheDocument();
  });

  // #7211 + review follow-up: an ISA is not a pension, but nor is every
  // SIPP-shaped label backend-included -- "Accounts included in this
  // forecast" as a single heading over every account was itself a false
  // claim, since no account list is ever sent to the forecast endpoint and
  // the backend only counts accounts whose account_type contains "sipp"
  // (DEFINED_CONTRIBUTION_ACCOUNT_TOKENS in backend/common/pension.py).
  // The fix splits into two honest groups instead of tagging a single list,
  // and does not filter any account off the page.
  it("renders account types as ISA/SIPP (not raw slugs) and groups accounts by whether the backend actually counts them", async () => {
    mockGetOwners.mockResolvedValue([
      {
        owner: "alex",
        full_name: "Alex Example",
        // "workplace-sipp" is not an exact "sipp" match but the backend's
        // substring rule counts it -- this is the finding 2 regression case.
        accounts: ["isa", "sipp", "gia", "workplace-sipp"],
      },
    ]);
    mockGetPensionForecast.mockResolvedValue({
      forecast: [],
      projected_pot_gbp: 0,
      pension_pot_gbp: 0,
      current_age: 30,
      retirement_age: 65,
      dob: "1990-01-01",
      earliest_retirement_age: null,
      retirement_income_breakdown: null,
      retirement_income_total_annual: null,
      desired_income_annual: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const snapshot = await screen.findByRole("region", {
      name: en.pensionForecast.header.heading,
    });
    const snapshotWithin = within(snapshot);

    // Two honest groups instead of one implying every account is used. The
    // "region" is present from the very first render (static markup), so
    // wait for the owner -> accounts effect chain to actually settle before
    // asserting on anything that depends on it.
    await snapshotWithin.findByText("Used in this forecast");
    expect(
      snapshotWithin.getByText(
        en.pensionForecast.header.otherAccountsHeading,
      ),
    ).toBeInTheDocument();

    // Every account type is still present -- none filtered out.
    const sippChip = snapshotWithin.getByText("SIPP");
    const workplaceSippChip = await snapshotWithin.findByText("Workplace Sipp");
    const isaChip = snapshotWithin.getByText("ISA");
    const giaChip = snapshotWithin.getByText("GIA");
    expect(snapshotWithin.queryByText("isa")).not.toBeInTheDocument();
    expect(snapshotWithin.queryByText("sipp")).not.toBeInTheDocument();
    expect(snapshotWithin.queryByText("gia")).not.toBeInTheDocument();

    // SIPP and workplace-sipp (substring match, like the backend) land in
    // the "used" group; ISA and GIA land in "other".
    const usedGroup = sippChip.closest("div")!;
    const otherGroup = isaChip.closest("div")!;
    expect(within(usedGroup).getByText("SIPP")).toBeInTheDocument();
    expect(within(usedGroup).getByText("Workplace Sipp")).toBeInTheDocument();
    expect(within(otherGroup).getByText("ISA")).toBeInTheDocument();
    expect(within(otherGroup).getByText("GIA")).toBeInTheDocument();
    expect(workplaceSippChip.closest("div")).toBe(usedGroup);
    expect(giaChip.closest("div")).toBe(otherGroup);
  });

  it("seeds the current pension pot from portfolio data before a forecast is run (#7211)", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: ["isa", "sipp"] },
    ]);
    mockGetPortfolio.mockResolvedValue({
      owner: "alex",
      as_of: "2026-01-01",
      trades_this_month: 0,
      trades_remaining: 0,
      total_value_estimate_gbp: 5200,
      accounts: [
        { account_type: "sipp", currency: "GBP", value_estimate_gbp: 4200, holdings: [] },
        { account_type: "isa", currency: "GBP", value_estimate_gbp: 1000, holdings: [] },
      ],
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const snapshot = await screen.findByRole("region", {
      name: en.pensionForecast.header.heading,
    });
    // Only the SIPP value counts toward the pension pot -- the ISA is not a
    // pension and must not be folded into the figure.
    const potLabel = within(snapshot).getByText("Current pension pot");
    await within(potLabel.parentElement as HTMLElement).findByText("£4,200.00");
    // getByText on purpose: the label renders together with the figure. It only
    // went missing when a leaked forecast response replaced both, and awaiting
    // it cannot bring it back (#11948).
    expect(
      within(snapshot).getByText("From your latest portfolio data"),
    ).toBeInTheDocument();
    expect(within(snapshot).queryByText(/not available/i)).not.toBeInTheDocument();
  });

  it("labels the pension pot as pending rather than 'Not available' when there's no portfolio pension data", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: ["isa"] },
    ]);
    mockGetPortfolio.mockResolvedValue({
      owner: "alex",
      as_of: "2026-01-01",
      trades_this_month: 0,
      trades_remaining: 0,
      total_value_estimate_gbp: 1000,
      accounts: [
        { account_type: "isa", currency: "GBP", value_estimate_gbp: 1000, holdings: [] },
      ],
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const snapshot = await screen.findByRole("region", {
      name: en.pensionForecast.header.heading,
    });
    await within(snapshot).findByText("Shown after you run a forecast");
    expect(within(snapshot).queryByText(/^Not available$/)).not.toBeInTheDocument();
  });

  it("relabels 'Death age' to 'Plan until age' with a sensible default and guidance", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const form = document.querySelector("form")!;
    expect(within(form).queryByText(/^Death age$/)).not.toBeInTheDocument();
    const planUntilAge = within(form).getByLabelText(/plan until age/i) as HTMLInputElement;
    expect(planUntilAge.value).toBe("90");
    expect(
      within(form).getByText(/how far into retirement to plan for/i),
    ).toBeInTheDocument();
    // The end of the plan is the user's choice, not a prediction (#12121).
    expect(within(form).getByText(/because you chose it/i)).toBeInTheDocument();
    // The official services card lists the same calculator, so look beside
    // the field.
    expect(
      within(document.getElementById("death-age-description")!).getByRole("link", {
        name: "ONS life expectancy calculator",
      }),
    ).toHaveAttribute(
      "href",
      expect.stringMatching(
        /^https:\/\/www\.ons\.gov\.uk\/.*lifeexpectancycalculator/,
      ),
    );
  });

  it("gives the state pension input a default value and guidance, and gives the contribution sliders an explicit defaults note", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);
    await readyForecastButton();

    const form = document.querySelector("form")!;
    const statePension = within(form).getByLabelText(/state pension \(/i) as HTMLInputElement;
    expect(statePension.value).toBe("12548");
    expect(
      within(form).getByText(/full new state pension for 2026\/27/i),
    ).toBeInTheDocument();
    expect(
      within(form).getAllByText(/starting example value/i).length,
    ).toBeGreaterThan(0);
  });

  const twoOwners = [
    { owner: "alex", full_name: "Alex Example", accounts: [] },
    { owner: "beth", full_name: "Beth Example", accounts: [] },
  ];

  const retiredForecast = {
    forecast: [{ age: 70, income: 10000 }],
    projected_pot_gbp: 100000,
    pension_pot_gbp: 0,
    current_age: 50,
    retirement_age: 60,
    dob: "1976-03-01",
    earliest_retirement_age: null,
    retirement_income_breakdown: {
      state_pension_annual: 9000,
      defined_contribution_annual: 3000,
    },
    retirement_income_total_annual: 12000,
  };

  it("calls only unsaved contributions examples (#11574)", async () => {
    mockGetOwners.mockResolvedValue(twoOwners.slice(0, 1));
    mockGetPensionSettings.mockResolvedValue({ monthly_savings: 400 });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    await readyForecastButton();

    // Only the employer slider is still on its default.
    expect(screen.getAllByText(/starting example value/i)).toHaveLength(1);
    fireEvent.change(
      screen.getByLabelText(en.pensionForecast.employerContributionLabel),
      { target: { value: "200" } },
    );
    expect(screen.queryByText(/starting example value/i)).toBeNull();
  });

  it("marks results out of date once an input changes (#11574)", async () => {
    mockGetOwners.mockResolvedValue(twoOwners.slice(0, 1));
    mockGetPensionForecast.mockResolvedValue(retiredForecast);

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    await userEvent.click(await readyForecastButton());
    await screen.findByText(/^pension pot$/i, { selector: "p" });
    const outOfDate = en.pensionForecast.future.outOfDate;
    expect(screen.queryByText(outOfDate)).toBeNull();

    const slider = screen.getByLabelText(/monthly pension contribution/i);
    fireEvent.change(slider, { target: { value: "600" } });
    expect(screen.getByText(outOfDate)).toBeInTheDocument();
    // Back to what was forecast: the results are current again.
    fireEvent.change(slider, { target: { value: "250" } });
    expect(screen.queryByText(outOfDate)).toBeNull();

    fireEvent.change(slider, { target: { value: "600" } });
    await userEvent.click(await readyForecastButton());
    await waitFor(() => expect(screen.queryByText(outOfDate)).toBeNull());
  });

  it("drops results when the owner changes (#11574)", async () => {
    mockGetOwners.mockResolvedValue(twoOwners);
    mockGetPensionForecast.mockResolvedValue(retiredForecast);

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    await userEvent.click(await readyForecastButton());
    await screen.findByRole("table", { name: /retirement income breakdown/i });

    await userEvent.selectOptions(screen.getByLabelText(/^account holder$/i), "beth");

    expect(
      screen.queryByRole("table", { name: /retirement income breakdown/i }),
    ).toBeNull();
  });

  it("shows each person's income by source when planning together (#11574)", async () => {
    mockGetOwners.mockResolvedValue(twoOwners);
    mockGetPensionSettings.mockImplementation(async (owner: string) =>
      owner === "alex" ? { partner: "beth" } : {},
    );
    // The breakdown is read from the cashflow rows (#11868), so the series
    // must cover the years the cashflow table walks through.
    mockGetPensionForecast.mockResolvedValue({
      ...retiredForecast,
      forecast: Array.from({ length: 45 }, (_, i) => ({
        age: 50 + i,
        income: 9000,
        state_pension_income: 9000,
        defined_benefit_income: 0,
        pot_income: 0,
        total_income: 9000,
      })),
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    await screen.findByLabelText(/beth example: retirement age/i);
    await userEvent.click(await readyForecastButton());

    for (const name of ["Alex Example", "Beth Example"]) {
      const table = await screen.findByRole("table", {
        name: new RegExp(`^${name}: income in \\d{4}, the first year retired`),
      });
      expect(within(table).getByText("State pension")).toBeInTheDocument();
      expect(within(table).getByText("£9,000")).toBeInTheDocument();
    }
  });

  it("warns of a tapered annual allowance without changing the contribution (#11573)", async () => {
    mockGetOwners.mockResolvedValue(twoOwners.slice(0, 1));
    mockGetPensionSettings.mockResolvedValue({
      current_salary_annual: 290000,
      monthly_savings: 5000,
      employer_contribution_monthly: 0,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    await readyForecastButton();

    const warning = screen.getByText(/tapered to/i).closest("div")!;
    expect(warning).toHaveAttribute("role", "alert");
    expect(warning).toHaveTextContent(/tapered to £45,000\.00 a year/i);
    expect(warning).toHaveTextContent(/£15,000\.00 over it/i);
    expect(warning).toHaveTextContent(/carry-forward .* not included/i);
    expect(warning).toHaveTextContent(/requested contributions of £60,000\.00/i);
    expect(warning).not.toHaveTextContent(/cap monthly contributions/i);
    expect(screen.getByLabelText(/monthly pension contribution/i)).toHaveValue(
      "5000",
    );
    expect(mockPutPensionSettings).not.toHaveBeenCalled();
  });

  it("sums contributions across both people, beside the household pot (#11910)", async () => {
    mockGetOwners.mockResolvedValue(twoOwners);
    mockGetPensionSettings.mockImplementation(async (owner: string) =>
      owner === "alex"
        ? { partner: "beth", monthly_savings: 200, employer_basis: "amount", employer_contribution_monthly: 100 }
        : { monthly_savings: 1000, employer_basis: "amount", employer_contribution_monthly: 500 },
    );

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    const label = await screen.findByText("Your monthly pension contribution", {
      selector: "dt",
    });
    const own = label.parentElement!;
    await waitFor(() => expect(own).toHaveTextContent("£1,200.00"));
    expect(own).toHaveTextContent(/alex example: £200\.00, beth example: £1,000\.00/i);
    const employer = screen
      .getByText("Employer contribution", { selector: "dt" })
      .parentElement!;
    expect(employer).toHaveTextContent("£600.00");
    expect(employer).toHaveTextContent("Total monthly contributions: £1,800.00");
    expect(employer).toHaveTextContent(/alex example: £100\.00, beth example: £500\.00/i);
  });

  it("warns for a partner, and says when the forecast projects less (#11573)", async () => {
    mockGetOwners.mockResolvedValue(twoOwners);
    mockGetPensionSettings.mockImplementation(async (owner: string) =>
      owner === "alex"
        ? { partner: "beth", current_salary_annual: 100000 }
        : {
            current_salary_annual: 250000,
            employer_basis: "percent",
            employer_percent: 50,
            monthly_savings: 0,
          },
    );

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    const warning = (await screen.findByText(/tapered to/i)).closest("div")!;
    // Only Beth's salary tapers; Alex's does not.
    expect(screen.getAllByText(/tapered to/i)).toHaveLength(1);
    expect(warning).toHaveTextContent(/beth example: .*£10,000\.00 a year/i);
    expect(warning).toHaveTextContent(/requested contributions of £125,000\.00/i);
    expect(warning).toHaveTextContent(
      /cap monthly contributions at £60,000\.00 a year, so the forecast projects less/i,
    );
  });

  it("caps your and your employer's contributions at the £5,000/month annual allowance combined", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);
    await readyForecastButton();

    const savings = screen.getByLabelText(/monthly pension contribution/i) as HTMLInputElement;
    const employer = screen.getByLabelText(
      en.pensionForecast.employerContributionLabel,
    ) as HTMLInputElement;
    expect(savings).toHaveAttribute("max", "5000");
    expect(employer).toHaveAttribute("max", "5000");

    fireEvent.change(savings, { target: { value: "4000" } });
    expect(savings.value).toBe("4000");
    // Employer default is £150 -> asking for £2,000 is clamped to the £1,000 left.
    fireEvent.change(employer, { target: { value: "2000" } });
    expect(employer.value).toBe("1000");
    fireEvent.change(savings, { target: { value: "4500" } });
    expect(savings.value).toBe("4000");
    expect(
      screen.getByText(/you \+ employer: £5,000\.00 a month/i),
    ).toBeInTheDocument();

    // With the employer slider taking the whole allowance, savings clamp to £0.
    fireEvent.change(savings, { target: { value: "0" } });
    fireEvent.change(employer, { target: { value: "5000" } });
    expect(employer.value).toBe("5000");
    fireEvent.change(savings, { target: { value: "500" } });
    expect(savings.value).toBe("0");
  });

  it("doesn't flag a later State Pension when retiring at state pension age", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionForecast.mockResolvedValue({
      forecast: [],
      projected_pot_gbp: 0,
      pension_pot_gbp: 0,
      current_age: 46,
      retirement_age: 67,
      state_pension_age: 67,
      dob: "1980-06-01",
      earliest_retirement_age: null,
      retirement_income_breakdown: {
        state_pension_annual: 12548,
        defined_benefit_annual: 0,
        defined_contribution_annual: 0,
      },
      retirement_income_total_annual: 12548,
      desired_income_annual: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    await userEvent.click(await readyForecastButton());
    await screen.findByText("Retirement income breakdown");
    expect(
      screen.queryByText(/state pension isn't paid until/i),
    ).not.toBeInTheDocument();
  });

  it("shows a profile load failure instead of passing it off as a missing date of birth", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionProfile.mockRejectedValue(
      Object.assign(new Error("The backend service is temporarily unavailable."), {
        status: 503,
      }),
    );

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    expect(
      await screen.findByText(
        "Couldn't load age details: The backend service is temporarily unavailable.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(en.pensionForecast.ages.ageNowUnknown),
    ).not.toBeInTheDocument();
  });

  it("offers minimum/moderate/comfortable retirement spending presets for single and couple households", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const spending = screen.getByLabelText(
      /monthly spending in retirement/i,
    ) as HTMLInputElement;

    await userEvent.click(screen.getByRole("button", { name: /^moderate/i }));
    // £32,700/yr single -> £2,725/month, rounded to the slider's £10 step.
    expect(spending.value).toBe("2730");
    expect(screen.getByRole("button", { name: /^moderate/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Selected card keeps the blue accent border but uses theme tokens for its
    // fill/text so it stays legible in dark mode (#11188).
    expect(screen.getByRole("button", { name: /^moderate/i })).toHaveClass(
      "border-blue-500",
      "bg-[var(--surface-muted-bg)]",
      "text-[var(--surface-card-color)]",
    );
    expect(screen.getByRole("button", { name: /^moderate/i })).not.toHaveClass("bg-blue-50");

    await userEvent.click(screen.getByRole("button", { name: /^couple$/i }));
    await userEvent.click(screen.getByRole("button", { name: /^comfortable/i }));
    // £62,700/yr couple -> £5,225/month.
    expect(spending.value).toBe("5230");
    expect(screen.getByText(/£62,700\/year/)).toBeInTheDocument();
  });

  it("shows age now and defaults the retirement age to the state pension age, sending a changed age with the forecast", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionProfile.mockResolvedValue({
      dob: "1980-06-01",
      current_age: 46.3,
      state_pension_age: 67,
    });
    mockGetPensionForecast.mockResolvedValue({
      forecast: [],
      projected_pot_gbp: 0,
      pension_pot_gbp: 0,
      current_age: 46.3,
      retirement_age: 60,
      state_pension_age: 67,
      dob: "1980-06-01",
      earliest_retirement_age: null,
      retirement_income_breakdown: {
        state_pension_annual: 0,
        defined_benefit_annual: 0,
        defined_contribution_annual: 1000,
      },
      retirement_income_total_annual: 1000,
      desired_income_annual: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const retirementAge = (await screen.findByDisplayValue("67")) as HTMLInputElement;
    expect(retirementAge).toBe(screen.getByLabelText(/^retirement age$/i));
    expect(screen.getByText("46")).toBeInTheDocument();
    expect(screen.getByText(/state pension age \(67\)/i)).toBeInTheDocument();
    expect(mockGetPensionProfile).toHaveBeenCalledWith("alex");

    fireEvent.change(retirementAge, { target: { value: "60" } });
    await userEvent.click(await readyForecastButton());

    await vi.waitFor(() =>
      expect(mockGetPensionForecast).toHaveBeenCalledWith(
        expect.objectContaining({ retirementAge: 60 }),
      ),
    );
    expect(
      await screen.findByText(/retiring at 60 means your state pension isn't paid until 67/i),
    ).toBeInTheDocument();
  });

  it("warns that no budget is saved and that unlisted spending counts as saved", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockResolvedValue({ death_age: 95 });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    await screen.findByDisplayValue("95");
    expect(screen.getByText(/no budget saved yet/i)).toBeInTheDocument();
    expect(
      screen.getByText(/anything you leave out is money the plan treats as saved/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/you can give a line the year it starts and the year it ends/i),
    ).toBeInTheDocument();
  });

  it("lets the budget lines set retirement spending", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    // A saved figure and line items together: the lines are what the household
    // spends, so they set retirement spending and the slider only reports them.
    mockGetPensionSettings.mockResolvedValue({
      monthly_spending: 3000,
      expense_items: [
        { label: "Mortgage", amount: 900, frequency: "monthly" },
        { label: "Groceries", amount: 400, frequency: "monthly" },
      ],
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    await readyForecastButton();

    // #11955: the total counts every line, so it is not labelled as retirement.
    expect(
      screen.queryByLabelText(/monthly spending in retirement/i),
    ).not.toBeInTheDocument();
    const slider = screen.getByLabelText(
      /today's monthly budget \(all lines\)/i,
    ) as HTMLInputElement;
    expect(slider).toBeDisabled();
    expect(slider).toHaveValue("1300");
    expect(screen.getByText(/set by your budget's line items/i)).toBeInTheDocument();
  });

  // Today is pinned to 2026. A retirement birthday already past (2020) gives
  // this year, because the cashflow table has no earlier rows.
  it.each([
    { dob: "1977-03-01", currentAge: 49.6016, year: "2032" },
    { dob: "1965-03-01", currentAge: 61.6016, year: "2026" },
  ])("names $year as the first retired year (#11956)", async (person) => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockResolvedValue({
      expense_items: [
        { label: "Mortgage", amount: 900, frequency: "monthly", end_year: 2031 },
        { label: "Groceries", amount: 400, frequency: "monthly" },
      ],
    });
    mockGetPensionForecast.mockResolvedValue({
      forecast: Array.from({ length: 30 }, (_, i) => ({ age: 49 + i, income: 0 })),
      projected_pot_gbp: 100000,
      pension_pot_gbp: 80000,
      current_age: person.currentAge,
      retirement_age: 55,
      dob: person.dob,
      earliest_retirement_age: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    await userEvent.click(await readyForecastButton());

    const table = await screen.findByRole("table", { name: /^cashflow$/i });
    // Retiring this year, today's spending already is the first retired year's
    // (#12013), so only a later year needs its own note.
    const note = new RegExp(`first retired year \\(${person.year}\\)`, "i");
    expect(screen.queryAllByText(note)).toHaveLength(
      person.year === "2026" ? 0 : 1,
    );
    // The same year as the table's first retired row.
    await userEvent.click(
      screen.getByRole("button", { name: /show all columns/i }),
    );
    const firstRetired = within(table)
      .getAllByRole("row")
      .find((row) => /retired/i.test(row.textContent ?? ""));
    expect(firstRetired).toHaveTextContent(new RegExp(`^${person.year}`));
  });

  it("saves the year a budget line ends", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockResolvedValue({
      expense_items: [{ label: "Mortgage", amount: 900, frequency: "monthly" }],
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    const endYear = await screen.findByLabelText(/year mortgage ends/i);
    fireEvent.change(endYear, { target: { value: "2035" } });

    await waitFor(() =>
      expect(mockPutPensionSettings).toHaveBeenLastCalledWith("alex", {
        expense_items: [
          { label: "Mortgage", amount: 900, frequency: "monthly", end_year: 2035 },
        ],
      }),
    );
  });

  it("saves the year a budget line starts", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockResolvedValue({
      expense_items: [{ label: "School fees", amount: 600, frequency: "monthly" }],
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    const startYear = await screen.findByLabelText(/year school fees starts/i);
    fireEvent.change(startYear, { target: { value: "2030" } });

    await waitFor(() =>
      expect(mockPutPensionSettings).toHaveBeenLastCalledWith("alex", {
        expense_items: [
          { label: "School fees", amount: 600, frequency: "monthly", start_year: 2030 },
        ],
      }),
    );
  });

  it("plots the pot income beside the State Pension and defined benefit line", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionForecast.mockResolvedValue({
      forecast: [
        { age: 50, income: 0, pot_income: 0, total_income: 0 },
        { age: 67, income: 11500, pot_income: 9000, total_income: 20500 },
      ],
      projected_pot_gbp: 180000,
      pension_pot_gbp: 180000,
      current_age: 50,
      retirement_age: 67,
      dob: "1976-03-01",
      earliest_retirement_age: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    await userEvent.click(await readyForecastButton());

    // #11570: the chart used to plot State and defined benefit income alone,
    // so the pot's own income was missing from the picture.
    expect(
      await screen.findByText(/the pot line is what the pot pays/i),
    ).toBeInTheDocument();
    const legend = Array.from(
      document.querySelectorAll(".recharts-legend-item-text"),
    ).map((item) => item.textContent);
    expect(legend).toContain("State Pension and defined benefit");
    expect(legend).toContain("Pension pot");
  });

  it("allows a retirement age before the pension can be drawn", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockResolvedValue({});
    mockGetPensionProfile.mockResolvedValue({
      dob: "1975-06-01",
      current_age: 51,
      state_pension_age: 67,
      pension_access_age: 57,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    const retirementAge = await screen.findByLabelText(/^retirement age$/i);
    // Retiring before the pot can be drawn is a plan bridged from savings, so
    // the field floors at the current age rather than the access age (#11608).
    await waitFor(() =>
      expect(Number(retirementAge.getAttribute("min"))).toBeLessThan(57),
    );
    await waitFor(() =>
      expect(
        screen.getByText(/you would live on savings until then/i),
      ).toBeInTheDocument(),
    );
  });

  it("names the person, not a file, when a pension record is not used", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionForecast.mockResolvedValue({
      forecast: [{ age: 50, income: 0 }],
      projected_pot_gbp: 0,
      pension_pot_gbp: 0,
      current_age: 50,
      retirement_age: 67,
      dob: "1976-03-01",
      earliest_retirement_age: null,
      unread_pension_records: ["pension-forecast.json"],
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(
      <MemoryRouter>
        <PensionForecast />
      </MemoryRouter>,
    );
    await userEvent.click(await readyForecastButton());

    const link = await screen.findByRole("link", {
      name: "Add an account for Alex Example",
    });
    expect(link).toHaveAttribute("href", "/accounts?owner=alex");
    const warning = link.closest('[role="alert"]');
    expect(warning).toHaveTextContent(
      "A pension may be missing from the pot: Alex Example has",
    );
    expect(warning).not.toHaveTextContent(/pension-forecast|json|folder/i);
  });

  it("lists a defined benefit account as left out of the pot", async () => {
    mockGetOwners.mockResolvedValue([
      {
        owner: "alex",
        full_name: "Alex Example",
        accounts: ["final-salary-pension"],
      },
    ]);

    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);

    // #11572: a defined benefit scheme is an income promise, so it must not be
    // silently treated as a pot of £0.
    const account = await screen.findByRole("link", {
      name: "Final Salary Pension",
    });
    expect(account.closest("p")).toHaveTextContent(
      /left out of the pot: Final Salary Pension/i,
    );
  });

  // The extraction of `humanizeForecastError` into `@/utils/forecastErrors`
  // is a pure refactor: the page's behaviour is unchanged, and these tests
  // exercise the shared utility directly so its contract stays pinned even
  // if the page stops calling it in the future.
  describe("humanizeForecastError (shared utility)", () => {
    it("maps the death_age/retirement_age detail to plain language with a known retirement age", () => {
      expect(
        humanizeForecastError("death_age must exceed retirement_age", {
          deathAge: 50,
          retirementAge: 67,
        }),
      ).toBe("Death age (50) must be after your retirement age (67).");
    });

    it("omits the retirement age when it is not yet known", () => {
      expect(
        humanizeForecastError("death_age must exceed retirement_age", {
          deathAge: 50,
          retirementAge: null,
        }),
      ).toBe("Death age (50) must be after your retirement age.");
    });

    // #11570: retiring before the pot can be drawn is no longer rejected, so
    // that old backend detail falls through to the generic input guidance
    // instead of claiming the age is not allowed.
    it("no longer claims an early retirement age is not allowed", () => {
      expect(
        humanizeForecastError(
          "retirement_age must be at least the minimum pension age of 57",
          { deathAge: 90, retirementAge: 55, status: 400 },
        ),
      ).toBe(
        "We couldn't calculate this forecast. Please check your inputs and try again.",
      );
    });

    it("trims the raw message before lookup so whitespace does not defeat the map", () => {
      expect(
        humanizeForecastError("  death_age must exceed retirement_age  ", {
          deathAge: 50,
          retirementAge: 67,
        }),
      ).toBe("Death age (50) must be after your retirement age (67).");
    });

    it("maps the missing/invalid dob detail to a profile-check message", () => {
      expect(
        humanizeForecastError("missing or invalid dob", {
          deathAge: 90,
          retirementAge: null,
        }),
      ).toBe(
        "We couldn't determine this owner's date of birth. Please check their profile details and try again.",
      );
    });

    it("falls back to generic input guidance for an unrecognised 4xx", () => {
      expect(
        humanizeForecastError("some_unmapped_detail", {
          deathAge: 90,
          retirementAge: null,
          status: 400,
        }),
      ).toBe(
        "We couldn't calculate this forecast. Please check your inputs and try again.",
      );
    });

    it("passes a 5xx message through instead of blaming the user's inputs", () => {
      expect(
        humanizeForecastError(
          "The backend service is temporarily unavailable. Please try again.",
          { deathAge: 90, retirementAge: null, status: 503 },
        ),
      ).toBe(
        "The backend service is temporarily unavailable. Please try again.",
      );
    });

    it("uses a generic fallback when the raw message is empty and no status is given", () => {
      expect(
        humanizeForecastError("   ", { deathAge: 90, retirementAge: null }),
      ).toBe("We couldn't calculate this forecast. Please try again.");
    });
  });

  it("submits the default state pension value as the full new State Pension", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionForecast.mockResolvedValue({
      forecast: [],
      projected_pot_gbp: 0,
      pension_pot_gbp: 0,
      current_age: 30,
      retirement_age: 65,
      dob: "1990-01-01",
      earliest_retirement_age: null,
      retirement_income_breakdown: null,
      retirement_income_total_annual: null,
      desired_income_annual: null,
    });

    const { default: PensionForecast } = await import("@/pages/PensionForecast");

    renderWithI18n(<PensionForecast />);

    const btn = await readyForecastButton();
    await userEvent.click(btn);

    await vi.waitFor(() =>
      expect(mockGetPensionForecast).toHaveBeenCalledWith(
        expect.objectContaining({ statePensionAnnual: 12548 }),
      ),
    );
  });
});

describe("PensionForecast relative view (#10022)", () => {
  beforeEach(() => {
    routeState = {
      mode: "owner",
      setMode: vi.fn(),
      selectedOwner: "",
      setSelectedOwner: vi.fn(),
      selectedGroup: "",
      setSelectedGroup: vi.fn(),
    };
    mockUseRoute.mockImplementation(() => routeState);
    mockGetOwners.mockResolvedValue([{ owner: "alex", full_name: "Alex Example", accounts: ["sipp"] }]);
    mockGetPortfolio.mockResolvedValue({
      owner: "alex",
      as_of: "",
      trades_this_month: 0,
      trades_remaining: 0,
      total_value_estimate_gbp: 14352.26,
      accounts: [{ account_type: "sipp", value_estimate_gbp: 14352.26, holdings: [] }],
    });
    mockGetPensionProfile.mockRejectedValue(new Error("missing or invalid dob"));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  const renderPage = async (relative: boolean) => {
    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    return renderWithI18n(
      <configContext.Provider value={configWith(relative)}>
        <PensionForecast />
      </configContext.Provider>,
    );
  };

  it("replaces the £ forecast with a notice", async () => {
    const { container } = await renderPage(true);

    expect(await screen.findByTestId("pension-relative-view-notice")).toHaveTextContent(
      "hidden while relative view is on",
    );
    // Not document.body: Recharts leaves its off-screen text-measuring span
    // there after an earlier test has drawn money ticks.
    expect(container.textContent).not.toMatch(/£/);
  });

  it("renders the forecast form when relative view is off", async () => {
    await renderPage(false);

    expect(await screen.findByText("Pension Forecast")).toBeInTheDocument();
    expect(screen.queryByTestId("pension-relative-view-notice")).not.toBeInTheDocument();
    expect(document.body.textContent).toMatch(/£/);
  });
});

describe("PensionForecast on load (#11869)", () => {
  it("runs the forecast once the saved settings are ready, without a click", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockResolvedValue({ monthly_savings: 400 });
    mockGetPensionForecast.mockClear();
    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    await waitFor(() => expect(mockGetPensionForecast).toHaveBeenCalledTimes(1));
  });
});

describe("PensionForecast what-if comparison (#11871, #12076)", () => {
  const RealObserver = window.IntersectionObserver;
  afterEach(() => {
    window.IntersectionObserver = RealObserver;
  });

  /** Keeps the what-if section out of view until the returned call. */
  function holdWhatIfs() {
    let show = () => {};
    window.IntersectionObserver = class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        const fire = () =>
          this.callback(
            [{ isIntersecting: true, target } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
        if (
          target.getAttribute("aria-label") === "What if one thing changed?"
        ) {
          show = fire;
        } else {
          fire();
        }
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
    return () => act(() => show());
  }

  const forecast = {
    forecast: [{ age: 70, income: 10000 }],
    projected_pot_gbp: 100000,
    pension_pot_gbp: 0,
    current_age: 50,
    retirement_age: 60,
    dob: "1976-03-01",
    earliest_retirement_age: null,
    retirement_income_breakdown: null,
  };

  /** Opens the page on a saved plan, then scrolls the what-ifs into view. */
  async function compare(
    saved: Record<string, unknown>,
    respond: (args: { investmentGrowthPct?: number }) => unknown = () =>
      forecast,
  ) {
    mockGetOwners.mockResolvedValue([
      { owner: "alex", full_name: "Alex Example", accounts: [] },
      { owner: "sam", full_name: "Sam Example", accounts: [] },
    ]);
    mockGetPensionSettings.mockImplementation(async (who: string) =>
      who === "alex" ? saved : {},
    );
    mockGetPensionForecast.mockImplementation(async (args) => respond(args));
    const scrollToWhatIfs = holdWhatIfs();
    const { default: PensionForecast } = await import("@/pages/PensionForecast");
    renderWithI18n(<PensionForecast />);
    await screen.findByRole("region", { name: "What if one thing changed?" });
    // The headroom figures forecast other ages on their own; let them finish.
    await waitFor(() =>
      expect(screen.getByTestId("headroom-age")).not.toHaveTextContent(
        en.pensionForecast.headroom.working,
      ),
    );
    mockGetPensionForecast.mockClear();
    mockPutPensionSettings.mockClear();

    scrollToWhatIfs();

    await screen.findByRole("rowheader", { name: /retiring at 62/i });
    return mockGetPensionForecast.mock.calls.map(([args]) => args);
  }

  /** Long enough for a changed setting to have been saved, had there been one. */
  const pastSaveDelay = () =>
    new Promise((resolve) =>
      setTimeout(resolve, PENSION_SETTINGS_SAVE_DELAY_MS + 100),
    );

  it("forecasts each change without saving anything", async () => {
    const asked = await compare({ monthly_savings: 400 });

    expect(screen.getByText(/Retiring at 58/)).toBeInTheDocument();
    expect(
      screen.getByText("Pension investment growth 3% a year instead of 5%"),
    ).toBeInTheDocument();
    const ages = asked.filter(
      (args) => args.investmentGrowthPct === 5 && args.deathAge === 90,
    );
    expect(ages.map((args) => args.retirementAge).sort()).toEqual([58, 62]);
    // The longer plans change only how far the forecast runs (#12121).
    const longer = asked.filter((args) => args.deathAge !== 90);
    expect(longer.map((args) => args.deathAge).sort()).toEqual([100, 95]
      .sort());
    expect(longer.map((args) => args.retirementAge)).toEqual([
      undefined,
      undefined,
    ]);
    // Lower growth keeps the retirement age on screen.
    const growth = asked.filter((args) => args.investmentGrowthPct === 3);
    expect(growth.map((args) => args.retirementAge)).toEqual([undefined]);
    expect(asked).toHaveLength(5);

    await pastSaveDelay();
    expect(mockPutPensionSettings).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/investment growth/i)).toHaveValue("1");
  });

  it("works out the lower-growth line from the lower-rate forecast", async () => {
    // Only the plan's rate leaves a pot large enough to see retirement through.
    const series = Array.from({ length: 40 }, (_, i) => ({
      age: 50 + i,
      income: 0,
    }));
    await compare(
      {
        current_salary_annual: 60000,
        current_expenses_monthly: 1000,
        monthly_spending: 3000,
      },
      ({ investmentGrowthPct }) => ({
        ...forecast,
        forecast: series,
        projected_pot_gbp: investmentGrowthPct === 3 ? 0 : 3000000,
      }),
    );

    const line = (label: string) =>
      screen.getByText(label).closest("tr")?.textContent;
    expect(line("Retiring at 60 (your plan)")).toContain(
      "Yes",
    );
    expect(line("Pension investment growth 3% a year instead of 5%")).toContain(
      "the savings run out",
    );
  });

  it("plans each person to at least the later age, saving nothing", async () => {
    const asked = await compare({ partner: "sam", death_age: 97 });

    const planned = (owner: string) =>
      asked
        .filter((args) => args.owner === owner)
        .map((args) => args.deathAge);
    // Sam plans to 90, so both later ages are offered; Alex never plans less.
    expect(planned("sam")).toEqual(expect.arrayContaining([95, 100]));
    expect(planned("alex")).toContain(100);
    expect(planned("alex")).not.toContain(95);
    expect(
      screen.getByText("Each plan runs to at least 95"),
    ).toBeInTheDocument();
    await pastSaveDelay();
    expect(mockPutPensionSettings).not.toHaveBeenCalled();
  });

  it("lowers the growth of both people's pots in a couple", async () => {
    const asked = await compare({ partner: "sam", career_path: "accelerated" });

    const slower = asked.filter((args) => args.investmentGrowthPct === 5);
    expect(slower.map((args) => args.owner).sort()).toEqual(["alex", "sam"]);
    await pastSaveDelay();
    expect(mockPutPensionSettings).not.toHaveBeenCalled();
  });
});

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createInstance } from "i18next";
import type { ReactElement } from "react";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PensionForecastSettings, PensionPlanHistory } from "@/api";
import {
  PlanChangeLog,
  PlanLockSwitches,
  PlanSaveStatus,
} from "@/components/PensionPlanHistory";
import { usePensionSettings } from "@/hooks/usePensionSettings";
import en from "@/locales/en/translation.json";

const api = vi.hoisted(() => ({
  getPensionSettings: vi.fn(),
  putPensionSettings: vi.fn(),
  getPensionPlanHistory: vi.fn(),
  putPensionPlanLock: vi.fn(),
  undoPensionPlanChange: vi.fn(),
}));

vi.mock("@/api", async () => ({
  ...(await vi.importActual<typeof import("@/api")>("@/api")),
  ...api,
}));

/** A stand-in for the server: one owner's stored plan and its log. */
let stored: PensionForecastSettings;
let log: PensionPlanHistory;

const entry = (id: string, old: number | null, next: number) => ({
  id,
  at: "2026-01-02T10:00:00Z",
  changes: [{ field: "retirement_age", old, new: next }],
  undone: false,
});

function Harness() {
  const plan = usePensionSettings("alex");
  const plans = [{ name: "Alex", plan }];
  return (
    <>
      <PlanLockSwitches plans={plans} />
      <fieldset disabled={plan.locked}>
        <button
          type="button"
          onClick={() => plan.update({ retirement_age: 57 })}
        >
          change
        </button>
      </fieldset>
      <button type="button" onClick={() => plan.update({ retirement_age: 50 })}>
        change anyway
      </button>
      <output>{plan.settings.retirement_age}</output>
      <PlanSaveStatus plans={plans} readOnly={false} />
      <PlanChangeLog plans={plans} owners={[]} />
      {plan.error && <p role="alert">{plan.error.kind}</p>}
    </>
  );
}

function renderWithEnglish(ui: ReactElement) {
  const i18n = createInstance();
  i18n.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
}

const renderHarness = () => renderWithEnglish(<Harness />);

const lockSwitch = () => screen.getByRole("switch", { name: "Lock plan" });

describe("Pension plan history", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stored = { retirement_age: 60 };
    log = { locked: false, entries: [] };
    api.getPensionSettings.mockImplementation(async () => stored);
    api.getPensionPlanHistory.mockImplementation(async () => log);
    api.putPensionSettings.mockImplementation(async (_owner, body) => {
      stored = body;
      log = { ...log, entries: [entry("one", 60, 57), ...log.entries] };
      return body;
    });
    api.undoPensionPlanChange.mockImplementation(async () => {
      stored = { retirement_age: 60 };
      log = { ...log, entries: [{ ...log.entries[0], undone: true }] };
      return { settings: stored, history: log };
    });
    api.putPensionPlanLock.mockImplementation(async (_owner, locked) => {
      log = { ...log, locked };
      return log;
    });
  });

  it("offers Undo after a save and restores the stored value", async () => {
    renderHarness();
    await waitFor(() => expect(lockSwitch()).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "change" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Undo" }, { timeout: 3000 }),
    );

    expect(api.undoPensionPlanChange).toHaveBeenCalledWith("alex", "one");
    await waitFor(() =>
      expect(screen.getByText("60", { selector: "output" })).toBeVisible(),
    );
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.getByText(/undone/)).toBeInTheDocument();
  });

  it("lists the old and new value of each change", async () => {
    log.entries = [entry("one", null, 57)];
    renderHarness();

    expect(
      await screen.findByText("Retirement age: not set → 57"),
    ).toBeInTheDocument();
  });

  it("blocks changes while the plan is locked", async () => {
    renderHarness();
    await waitFor(() => expect(lockSwitch()).toBeEnabled());

    await userEvent.click(lockSwitch());
    await waitFor(() => expect(lockSwitch()).toBeChecked());
    expect(screen.getByRole("button", { name: "change" })).toBeDisabled();
    await userEvent.click(
      screen.getByRole("button", { name: "change anyway" }),
    );

    expect(screen.getByText("60", { selector: "output" })).toBeVisible();
    // Past the autosave delay: nothing was queued to be written.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(api.putPensionSettings).not.toHaveBeenCalled();
  });

  it("shows the stored plan when it was locked elsewhere", async () => {
    api.putPensionSettings.mockImplementation(async () => {
      log = { ...log, locked: true };
      throw Object.assign(new Error("locked"), { status: 423 });
    });
    renderHarness();
    await waitFor(() => expect(lockSwitch()).toBeEnabled());

    await userEvent.click(screen.getByRole("button", { name: "change" }));

    expect(await screen.findByRole("alert", {}, { timeout: 3000 })).toHaveTextContent(
      "save",
    );
    expect(screen.getByText("60", { selector: "output" })).toBeVisible();
    expect(lockSwitch()).toBeChecked();
  });
});

/** Two people on the form, as when a household budget is saved on both. */
function Household() {
  const alex = usePensionSettings("alex");
  const sam = usePensionSettings("sam");
  const plans = [
    { name: "Alex", plan: alex },
    { name: "Sam", plan: sam },
  ];
  return (
    <>
      <PlanLockSwitches plans={plans} />
      <button
        type="button"
        onClick={() => {
          alex.update({ monthly_spending: 2500 });
          sam.update({ monthly_spending: 2500 });
        }}
      >
        change both
      </button>
      <button
        type="button"
        onClick={() => alex.update({ monthly_spending: 2500 })}
      >
        change one
      </button>
      <PlanSaveStatus plans={plans} readOnly={false} />
    </>
  );
}

describe("Pension plan undo with two people", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const logs: Record<string, PensionPlanHistory> = {};
    const logFor = (owner: string) =>
      (logs[owner] ??= { locked: false, entries: [] });
    api.getPensionSettings.mockResolvedValue({});
    api.getPensionPlanHistory.mockImplementation(async (owner) =>
      logFor(owner),
    );
    api.putPensionSettings.mockImplementation(async (owner, body) => {
      logs[owner] = { locked: false, entries: [entry(owner, null, 57)] };
      return body;
    });
    api.undoPensionPlanChange.mockImplementation(async (owner) => ({
      settings: {},
      history: logFor(owner),
    }));
  });

  const clickThenUndo = async (name: string) => {
    renderWithEnglish(<Household />);
    await waitFor(() =>
      screen
        .getAllByRole("switch")
        .forEach((element) => expect(element).toBeEnabled()),
    );
    await userEvent.click(screen.getByRole("button", { name }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Undo" }, { timeout: 3000 }),
    );
  };

  it("undoes a shared change on both people", async () => {
    await clickThenUndo("change both");

    await waitFor(() =>
      expect(api.undoPensionPlanChange).toHaveBeenCalledTimes(2),
    );
    expect(api.undoPensionPlanChange).toHaveBeenCalledWith("alex", "alex");
    expect(api.undoPensionPlanChange).toHaveBeenCalledWith("sam", "sam");
  });

  it("undoes one person's change and rereads the other", async () => {
    await clickThenUndo("change one");

    await waitFor(() =>
      expect(api.getPensionSettings).toHaveBeenCalledTimes(3),
    );
    expect(api.getPensionSettings).toHaveBeenLastCalledWith("sam");
    expect(api.undoPensionPlanChange).toHaveBeenCalledTimes(1);
  });
});

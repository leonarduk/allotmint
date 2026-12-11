import { render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { OwnerPortfolioActions } from "@/components/OwnerPortfolioActions";
import { AuthContext } from "@/AuthContext";
import { complianceForOwner } from "@/api";

vi.mock("@/api", () => ({
  complianceForOwner: vi.fn().mockResolvedValue({ warnings: [] }),
  getValueAtRisk: vi.fn(),
  recomputeValueAtRisk: vi.fn(),
  getVarBreakdown: vi.fn(),
  getReconciliationProvider: vi.fn().mockResolvedValue({ llm_provider: "ollama", sent_to_cloud: false }),
}));

const accounts = [
  { account_type: "isa", currency: "GBP", holdings: [] },
] as unknown as import("@/types").Account[];

const baseProps = {
  owner: "alice",
  asOf: "2026-01-01",
  accounts,
  activeAccountType: null,
  onDateChange: vi.fn(),
  onMutated: vi.fn(),
};

const LocationSearch = () => <output data-testid="search">{useLocation().search}</output>;

describe("OwnerPortfolioActions", () => {
  beforeEach(() => {
    vi.mocked(complianceForOwner).mockClear();
  });

  // Issue #7411: the portfolio action bar is the primary entry point for
  // "Add holding" / "Import CSV" — these must disable themselves for a
  // demo-scoped session. Account creation moved to /accounts (#11615), so it
  // is no longer part of this bar.
  it("disables the mutating action buttons when demoReadOnly is true", () => {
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
        <OwnerPortfolioActions {...baseProps} />
      </AuthContext.Provider>,
      { wrapper: MemoryRouter },
    );

    const addPosition = screen.getByRole("button", { name: /add position/i });
    const importCsv = screen.getByRole("button", { name: /import csv/i });

    expect(addPosition).toBeDisabled();
    expect(importCsv).toBeDisabled();
    expect(addPosition).toHaveAttribute("title");
    expect(importCsv).toHaveAttribute("title");
  });

  it("leaves the action buttons enabled for an ordinary signed-in session", () => {
    render(<OwnerPortfolioActions {...baseProps} />, { wrapper: MemoryRouter });

    expect(screen.getByRole("button", { name: /add position/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /import csv/i })).toBeEnabled();
  });

  it("no longer offers account creation on the group page (#11615)", () => {
    render(<OwnerPortfolioActions {...baseProps} />, { wrapper: MemoryRouter });

    expect(screen.queryByRole("button", { name: /add account/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /edit account/i })).toBeInTheDocument();
  });

  // #12075: the Dashboard's "Data as of" list links here to reconcile one account.
  it("opens statement reconciliation on the account named in the URL", () => {
    const twoAccounts = [
      ...accounts,
      { account_type: "sipp", currency: "GBP", holdings: [] },
    ] as unknown as import("@/types").Account[];
    render(
      <MemoryRouter initialEntries={["/?owner=alice&reconcile=sipp"]}>
        <OwnerPortfolioActions {...baseProps} accounts={twoAccounts} />
        <LocationSearch />
      </MemoryRouter>,
    );

    expect(screen.getByRole("combobox", { name: /account/i })).toHaveValue("sipp");
    // The request is spent, so a reload or Back does not reopen the panel.
    expect(screen.getByTestId("search")).toHaveTextContent(/^\?owner=alice$/);
  });
});

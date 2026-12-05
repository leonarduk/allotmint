import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as api from "@/api";
import { AuthContext } from "@/AuthContext";
import AccountManagement from "@/pages/AccountManagement";

vi.mock("@/api", () => ({
  getOwners: vi.fn(),
  getPortfolio: vi.fn(),
  getTransactions: vi.fn(),
  createOwner: vi.fn(),
  deleteOwner: vi.fn(),
  deleteAccount: vi.fn(),
  deleteTransaction: vi.fn(),
  createCashTransaction: vi.fn(),
  updateCashTransaction: vi.fn(),
  createTransaction: vi.fn(),
  updateTransaction: vi.fn(),
  createAccount: vi.fn(),
  updateAccount: vi.fn(),
  getProviders: vi.fn(),
}));

const owners = [
  { owner: "alice", full_name: "Alice Example", accounts: ["isa", "isa-2"], has_transactions_artifact: true },
];

const portfolio = {
  owner: "alice",
  as_of: "2026-01-01",
  trades_this_month: 0,
  trades_remaining: 0,
  total_value_estimate_gbp: 0,
  accounts: [
    {
      account_type: "isa",
      display_name: "Rainy day",
      isa_kind: "cash" as const,
      currency: "GBP",
      holdings: [],
    },
    {
      account_type: "isa-2",
      display_name: "Main ISA",
      isa_kind: "stocks_and_shares" as const,
      currency: "GBP",
      holdings: [],
    },
  ],
};

const rows = [
  {
    owner: "alice",
    account: "isa",
    id: "alice:isa:0",
    date: "2026-01-02",
    type: "DEPOSIT",
    amount_minor: 10000,
    reason: "monthly top up",
  },
];

type User = ReturnType<typeof userEvent.setup>;

function renderPage() {
  return render(
    <AuthContext.Provider
      value={{
        user: null,
        setUser: vi.fn(),
        logout: null,
        setLogout: vi.fn(),
        demoReadOnly: false,
        setDemoReadOnly: vi.fn(),
      }}
    >
      <AccountManagement />
    </AuthContext.Provider>,
  );
}

describe("Account management page", () => {
  beforeEach(() => {
    vi.mocked(api.getOwners).mockResolvedValue(owners as never);
    vi.mocked(api.getProviders).mockResolvedValue({ providers: [] });
    vi.mocked(api.getPortfolio).mockResolvedValue(portfolio as never);
    vi.mocked(api.getTransactions).mockResolvedValue(rows as never);
    vi.mocked(api.deleteAccount).mockReset();
    vi.mocked(api.deleteOwner).mockReset();
    vi.mocked(api.deleteTransaction).mockReset();
  });

  it("lists household users, their accounts and the selected account's transactions", async () => {
    renderPage();

    expect(await screen.findByRole("heading", { name: "Account management" })).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: "Alice Example" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Rainy day/ })).toBeInTheDocument();
    expect(await screen.findByText(/monthly top up/)).toBeInTheDocument();
  });

  it("offers cash-only entry on a cash ISA (#11615)", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: /Add transaction/i }));

    expect(screen.getByText(/A cash ISA accepts cash transactions only/)).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "BUY" })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Deposit" })).toBeInTheDocument();
  });

  it("offers trade entry on an account that is not a cash ISA", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: /Main ISA/ }));
    await user.click(screen.getByRole("button", { name: /Add transaction/i }));

    expect(screen.queryByText(/A cash ISA accepts cash transactions only/)).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: "BUY" })).toBeInTheDocument();
  });

  it("offers no dividend entry on a cash ISA (#11615)", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: /Add transaction/i }));

    expect(screen.queryByRole("option", { name: "Dividend" })).not.toBeInTheDocument();
  });

  it("keeps a saved cash row's type, which the API cannot change", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText(/monthly top up/);
    await user.click(screen.getByRole("button", { name: "Edit transaction" }));

    expect(screen.getByRole("combobox", { name: "Type" })).toBeDisabled();
  });

  it("closes an open editor when another account is selected", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText(/monthly top up/);
    await user.click(screen.getByRole("button", { name: "Edit transaction" }));
    await user.click(screen.getByRole("button", { name: /Main ISA/ }));

    expect(screen.queryByRole("combobox", { name: "Type" })).not.toBeInTheDocument();
  });

  it("shows why the API refused to remove a user", async () => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(api.deleteOwner).mockRejectedValue(
      Object.assign(new Error("Owner still holds accounts: isa.json"), { status: 409 }),
    );
    renderPage();

    await screen.findByRole("button", { name: /Rainy day/ });
    await user.click(screen.getByRole("button", { name: "Remove user" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Owner still holds accounts: isa.json");
    confirmSpy.mockRestore();
  });

  it("does not report a failed account load as having no accounts (#11640)", async () => {
    vi.mocked(api.getPortfolio).mockRejectedValue(Object.assign(new Error("Owner not found"), { status: 404 }));
    renderPage();

    expect(await screen.findByText("This user's accounts could not be loaded.")).toBeInTheDocument();
    expect(screen.queryByText(/No accounts yet/)).not.toBeInTheDocument();
  });

  it.each([
    ["another user is selected", (user: User) => user.selectOptions(screen.getByRole("combobox", { name: "Select a household user" }), "bob")],
    ["another account is selected", (user: User) => user.click(screen.getByRole("button", { name: /Main ISA/ }))],
    ["an editor is opened", (user: User) => user.click(screen.getByRole("button", { name: "Edit account" }))],
    ["another removal starts", (user: User) => user.click(screen.getByRole("button", { name: "Remove account" }))],
  ])("clears a failed action's error when %s (#11642)", async (_case, act) => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(api.getOwners).mockResolvedValue([...owners, { ...owners[0], owner: "bob", full_name: "Bob Example" }] as never);
    vi.mocked(api.deleteOwner).mockRejectedValue(
      Object.assign(new Error("Owner still holds accounts: isa.json"), { status: 409 }),
    );
    vi.mocked(api.deleteAccount).mockResolvedValue({ status: "deleted" } as never);
    renderPage();

    await screen.findByRole("button", { name: /Rainy day/ });
    await user.click(screen.getByRole("button", { name: "Remove user" }));
    await screen.findByRole("alert");
    await act(user);

    await waitFor(() => expect(screen.queryByText(/Owner still holds accounts/)).not.toBeInTheDocument());
    confirmSpy.mockRestore();
  });

  it("removes an account only after the confirmation", async () => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(api.deleteAccount).mockResolvedValue({ status: "deleted", owner: "alice", account: "isa", transactions_deleted: 0 });
    renderPage();

    await screen.findByRole("button", { name: /Rainy day/ });
    await user.click(screen.getByRole("button", { name: "Remove account" }));

    expect(confirmSpy).toHaveBeenCalled();
    expect(api.deleteAccount).toHaveBeenCalledWith("alice", "isa");
    confirmSpy.mockRestore();
  });

  it("lets a user with no accounts create their first one", async () => {
    const user = userEvent.setup();
    vi.mocked(api.getPortfolio).mockResolvedValue({ ...portfolio, accounts: [] } as never);
    vi.mocked(api.createAccount).mockResolvedValue({ account: "isa" } as never);
    renderPage();

    await screen.findByRole("option", { name: "Alice Example" });
    await user.click(screen.getByRole("button", { name: /Add account/ }));
    await user.type(screen.getByRole("textbox", { name: /name/i }), "First ISA");
    await user.click(screen.getByRole("button", { name: "Add account" }));

    expect(api.createAccount).toHaveBeenCalledWith(expect.objectContaining({ owner: "alice" }));
  });

  it("creates a household user with a lower-cased id", async () => {
    const user = userEvent.setup();
    vi.mocked(api.createOwner).mockResolvedValue({ status: "created" } as never);
    renderPage();

    await user.click(await screen.findByRole("button", { name: /Add user/ }));
    await user.type(screen.getByRole("textbox", { name: "User id" }), "Bob");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(api.createOwner).toHaveBeenCalledWith({ owner: "bob" });
  });

  it("forces the removal of an account with transactions only after a second confirmation", async () => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(api.deleteAccount)
      .mockRejectedValueOnce(Object.assign(new Error("has transactions"), { status: 409 }))
      .mockResolvedValue({ status: "deleted" } as never);
    renderPage();

    await screen.findByRole("button", { name: /Rainy day/ });
    await user.click(screen.getByRole("button", { name: "Remove account" }));

    await waitFor(() => expect(api.deleteAccount).toHaveBeenLastCalledWith("alice", "isa", true));
    expect(confirmSpy).toHaveBeenCalledTimes(2);
    confirmSpy.mockRestore();
  });

  it("saves an edit to a cash row without sending its type", async () => {
    const user = userEvent.setup();
    vi.mocked(api.updateCashTransaction).mockResolvedValue({} as never);
    renderPage();

    await screen.findByText(/monthly top up/);
    await user.click(screen.getByRole("button", { name: "Edit transaction" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(api.updateCashTransaction).toHaveBeenCalledWith("alice:isa:0", {
      owner: "alice",
      account: "isa",
      amount_minor: 10000,
      date: "2026-01-02",
      reason: "monthly top up",
    });
  });

  it("links each account's provider beside its button and lists providers", async () => {
    vi.mocked(api.getProviders).mockResolvedValue({
      providers: [{ id: "example-bank", name: "Example Bank", url: "https://example.com/" }],
    });
    vi.mocked(api.getPortfolio).mockResolvedValue({
      ...portfolio,
      accounts: [{ ...portfolio.accounts[0], provider_id: "example-bank" }, portfolio.accounts[1]],
    } as never);
    renderPage();

    const account = (await screen.findByRole("button", { name: /Rainy day/ })).closest("li")!;
    const link = await within(account).findByRole("link", { name: "Example Bank" });

    expect(link).toHaveAttribute("href", "https://example.com/");
    expect(within(account).getByRole("button", { name: /Rainy day/ })).not.toContainElement(link);
    expect(screen.getByRole("heading", { name: "Providers" })).toBeInTheDocument();
  });
});

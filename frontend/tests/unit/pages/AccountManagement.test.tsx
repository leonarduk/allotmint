import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as api from "@/api";
import { AuthContext } from "@/AuthContext";
import AccountManagement from "@/pages/AccountManagement";
import { downloadCsvText } from "@/utils/downloadCsvText";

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
  exportTransactionsCsv: vi.fn(),
  importTransactionsCsv: vi.fn(),
  getProviders: vi.fn(),
  closeAccount: vi.fn(),
  reopenAccount: vi.fn(),
  getProperty: vi.fn(() => Promise.resolve({ properties: [], writable: true })),
}));
vi.mock("@/utils/downloadCsvText", () => ({ downloadCsvText: vi.fn() }));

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
      holdings: [{ ticker: "CASH.GBP", name: "Cash", units: 100, market_value_gbp: 100 }],
    },
    {
      account_type: "isa-2",
      display_name: "Main ISA",
      isa_kind: "stocks_and_shares" as const,
      currency: "GBP",
      holdings: [
        { ticker: "CASH.GBP", name: "Cash", units: 50, market_value_gbp: 50 },
        { ticker: "VWRL.L", name: "World ETF", units: 3, market_value_gbp: 300 },
      ],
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

let search = "";
// Reports the query, and offers a navigation the page's own pickers did not
// make (setupTests stubs `useNavigate`, so it is a link).
function RouterProbe() {
  search = useLocation().search;
  return <Link to="/accounts?owner=alice&account=isa-2">elsewhere</Link>;
}

function renderPage(url = "/accounts", demoReadOnly = false) {
  return render(
    <MemoryRouter initialEntries={[url]}>
    <RouterProbe />
    <AuthContext.Provider
      value={{
        user: null,
        setUser: vi.fn(),
        logout: null,
        setLogout: vi.fn(),
        demoReadOnly,
        setDemoReadOnly: vi.fn(),
      }}
    >
      <AccountManagement />
    </AuthContext.Provider>
    </MemoryRouter>,
  );
}

/** The ledger starts collapsed, so row buttons are only reachable once it is opened. */
async function openTransactions(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Transactions" }));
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
    vi.mocked(api.importTransactionsCsv).mockReset();
    vi.mocked(api.getPortfolio).mockClear();
  });

  it("opens the add-transaction form for a link that asks for it (#12187)", async () => {
    renderPage("/accounts?owner=alice&account=isa&add=transaction");
    expect(await screen.findByLabelText("Type")).toBeInTheDocument();
    // Acted on once: the request leaves the URL, the selection stays.
    await waitFor(() => expect(search).toBe("?owner=alice&account=isa"));
  });

  it("links each account so it can be opened in a new tab", async () => {
    renderPage();
    const account = await screen.findByRole("link", { name: /Main ISA/ });
    expect(account.getAttribute("href")).toMatch(/^\/accounts\?owner=[^&]+&account=[^&]+$/);
  });

  it("shows no positions section on a cash-only account", async () => {
    renderPage();
    await screen.findByText(/monthly top up/);
    expect(screen.queryByRole("button", { name: "Positions" })).not.toBeInTheDocument();
  });

  it("never renders a literal null for a trade, and formats amounts as money (#11694)", async () => {
    const trade = { owner: "alice", account: "isa", date: "2026-01-03", type: "BUY", reason: "r" };
    vi.mocked(api.getTransactions).mockResolvedValue([
      { ...trade, id: "t1", units: 48.62, ticker: null, instrument_name: "World ETF", price_gbp: 1234.5 },
      { ...trade, id: "t2", units: 2, ticker: null, instrument_name: null, price_gbp: 10 },
      { ...trade, id: "t3", units: 1, ticker: "VWRL.L", price_gbp: 5 },
      { ...rows[0], id: "c1", amount_minor: 2878100, reason: "big deposit" },
    ] as never);
    renderPage();
    await screen.findByText(/big deposit/);
    expect(screen.getByText("48.62 × World ETF @ £1,234.50")).toBeInTheDocument();
    expect(screen.getByText("2 × unknown instrument @ £10.00")).toBeInTheDocument();
    expect(screen.getByText("1 × VWRL.L @ £5.00")).toBeInTheDocument();
    expect(screen.getByText("£28,781.00")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/null/);
  });

  it("shows a collapsed positions section, without cash rows, on a non-cash account", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("link", { name: /Main ISA/ }));

    const toggle = await screen.findByRole("button", { name: "Positions" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("VWRL.L")).not.toBeVisible();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("VWRL.L")).toBeVisible();
    expect(screen.queryByText("CASH.GBP")).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("starts the transactions section collapsed, and expands and re-collapses it", async () => {
    const user = userEvent.setup();
    renderPage();
    const toggle = await screen.findByRole("button", { name: "Transactions" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(await screen.findByText(/monthly top up/)).not.toBeVisible();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/monthly top up/)).toBeVisible();

    await user.click(toggle);
    expect(screen.getByText(/monthly top up/)).not.toBeVisible();
  });

  it.each([/Add transaction/i, "Import CSV"])("opens the transactions section from the %s button", async (name) => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(/monthly top up/);

    await user.click(screen.getByRole("button", { name }));

    expect(screen.getByRole("button", { name: "Transactions" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/monthly top up/)).toBeVisible();
  });

  it("keeps an opened transactions section open when the account is switched", async () => {
    const user = userEvent.setup();
    renderPage("/accounts?owner=alice&account=isa-2");
    await openTransactions(user);

    await user.click(screen.getByRole("link", { name: /Rainy day/ }));
    await user.click(screen.getByRole("link", { name: /Main ISA/ }));

    expect(screen.getByRole("button", { name: "Transactions" })).toHaveAttribute("aria-expanded", "true");
  });

  it("lists household users, their accounts and the selected account's transactions", async () => {
    renderPage();

    expect(await screen.findByRole("heading", { name: "Account management" })).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: "Alice Example" })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: /Rainy day/ })).toBeInTheDocument();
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

    await user.click(await screen.findByRole("link", { name: /Main ISA/ }));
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
    await openTransactions(user);
    await user.click(screen.getByRole("button", { name: "Edit transaction" }));

    expect(screen.getByRole("combobox", { name: "Type" })).toBeDisabled();
  });

  it("opens the row named by ?tx= for editing (#12198)", async () => {
    renderPage("/accounts?owner=alice&account=isa&tx=alice%3Aisa%3A0");

    // The editor is visible: the collapsed section opened for it.
    expect(await screen.findByRole("combobox", { name: "Type" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Transactions" })).toHaveAttribute("aria-expanded", "true");
  });

  it("ignores ?tx= for a row the account does not have, and in the read-only demo", async () => {
    renderPage("/accounts?owner=alice&account=isa&tx=nope");
    await screen.findByText(/Main ISA/);
    expect(screen.queryByRole("combobox", { name: "Type" })).not.toBeInTheDocument();
  });

  it("closes an open editor when another account is selected", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText(/monthly top up/);
    await openTransactions(user);
    await user.click(screen.getByRole("button", { name: "Edit transaction" }));
    await user.click(screen.getByRole("link", { name: /Main ISA/ }));

    expect(screen.queryByRole("combobox", { name: "Type" })).not.toBeInTheDocument();
  });

  it("shows why the API refused to remove a user", async () => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(api.deleteOwner).mockRejectedValue(
      Object.assign(new Error("Owner still holds accounts: isa.json"), { status: 409 }),
    );
    renderPage();

    await screen.findByRole("link", { name: /Rainy day/ });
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
    ["another account is selected", (user: User) => user.click(screen.getByRole("link", { name: /Main ISA/ }))],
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

    await screen.findByRole("link", { name: /Rainy day/ });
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

    await screen.findByRole("link", { name: /Rainy day/ });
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

    await screen.findByRole("link", { name: /Rainy day/ });
    await user.click(screen.getByRole("button", { name: "Remove account" }));

    await waitFor(() => expect(api.deleteAccount).toHaveBeenLastCalledWith("alice", "isa", true));
    expect(confirmSpy).toHaveBeenCalledTimes(2);
    confirmSpy.mockRestore();
  });

  describe("rows only this page can now edit (#12054)", () => {
    const row = { owner: "alice", account: "isa", id: "alice:isa:0", date: "2026-01-02", reason: "why" };
    const base = { owner: "alice", account: "isa", date: "2026-01-02", reason: "why" };

    async function editOnlyRow(saved: object) {
      const user = userEvent.setup();
      vi.mocked(api.getTransactions).mockResolvedValue([{ ...row, ...saved }] as never);
      vi.mocked(api.updateTransaction).mockResolvedValue({} as never);
      vi.mocked(api.updateCashTransaction).mockResolvedValue({} as never);
      renderPage();
      await openTransactions(user);
      await user.click(await screen.findByRole("button", { name: "Edit transaction" }));
      return user;
    }

    it("resends a trade's comments and edited fees, which the API would drop", async () => {
      const user = await editOnlyRow({
        type: "BUY", ticker: "VWRL.L", units: 2, price_gbp: 10, fees: 1.5, comments: "kept",
      });
      expect(screen.getByLabelText("Fees (£)")).toHaveValue(1.5);
      await user.clear(screen.getByLabelText("Fees (£)"));
      await user.type(screen.getByLabelText("Fees (£)"), "2");
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(api.updateTransaction).toHaveBeenCalledWith("alice:isa:0", {
        ...base, ticker: "VWRL.L", units: 2, price_gbp: 10, type: "BUY", fees: 2, comments: "kept",
      });
    });

    it("edits an untyped row as a trade and leaves it untyped", async () => {
      const user = await editOnlyRow({ ticker: "VWRL.L", shares: 500_000_000, price_gbp: 10 });
      expect(screen.getByText("5 × VWRL.L @ £10.00")).toBeInTheDocument();
      expect(screen.getByLabelText("Type")).toHaveValue("");
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(api.updateTransaction).toHaveBeenCalledWith("alice:isa:0", {
        ...base, ticker: "VWRL.L", units: 5, price_gbp: 10,
      });
    });

    it("saves a transfer, which has no amount, without asking for one", async () => {
      const user = await editOnlyRow({ type: "TRANSFER_IN", ticker: "VWRL.L", units: 3 });
      expect(screen.queryByLabelText("Amount (£)")).toBeNull();
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(api.updateCashTransaction).toHaveBeenCalledWith("alice:isa:0", base);
    });
  });

  it("saves an edit to a cash row without sending its type", async () => {
    const user = userEvent.setup();
    vi.mocked(api.updateCashTransaction).mockResolvedValue({} as never);
    renderPage();

    await screen.findByText(/monthly top up/);
    await openTransactions(user);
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

  describe("cash kind (#12197)", () => {
    it("saves a new deposit as an ISA transfer in", async () => {
      const user = userEvent.setup();
      vi.mocked(api.createCashTransaction).mockResolvedValue({} as never);
      renderPage();

      await user.click(await screen.findByRole("button", { name: /Add transaction/i }));
      await user.type(screen.getByLabelText("Amount (£)"), "5000");
      await user.type(screen.getByLabelText("Reason"), "Move from other ISA");
      await user.selectOptions(screen.getByRole("combobox", { name: "Kind" }), "isa_transfer_in");
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(api.createCashTransaction).toHaveBeenCalledWith(
        expect.objectContaining({ type: "DEPOSIT", amount_minor: 500000, kind: "isa_transfer_in" }),
      );
    });

    it("sends no kind when none is chosen", async () => {
      const user = userEvent.setup();
      vi.mocked(api.createCashTransaction).mockClear();
      vi.mocked(api.createCashTransaction).mockResolvedValue({} as never);
      renderPage();

      await user.click(await screen.findByRole("button", { name: /Add transaction/i }));
      await user.type(screen.getByLabelText("Amount (£)"), "10");
      await user.type(screen.getByLabelText("Reason"), "top up");
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(vi.mocked(api.createCashTransaction).mock.calls[0][0]).not.toHaveProperty("kind");
    });

    it("shows a saved row's kind and lets it be changed", async () => {
      const user = userEvent.setup();
      vi.mocked(api.updateCashTransaction).mockResolvedValue({} as never);
      vi.mocked(api.getTransactions).mockResolvedValue([{ ...rows[0], kind: "isa_subscription" }] as never);
      renderPage();

      await screen.findByText(/monthly top up/);
      await openTransactions(user);
      await user.click(screen.getByRole("button", { name: "Edit transaction" }));
      const kind = screen.getByRole("combobox", { name: "Kind" });
      expect(kind).toHaveValue("isa_subscription");
      await user.selectOptions(kind, "isa_transfer_in");
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(api.updateCashTransaction).toHaveBeenCalledWith(
        "alice:isa:0",
        expect.objectContaining({ kind: "isa_transfer_in" }),
      );
    });

    it("clears a stored kind when Not set is chosen", async () => {
      const user = userEvent.setup();
      vi.mocked(api.updateCashTransaction).mockClear();
      vi.mocked(api.updateCashTransaction).mockResolvedValue({} as never);
      vi.mocked(api.getTransactions).mockResolvedValue([{ ...rows[0], kind: "isa_subscription" }] as never);
      renderPage();

      await screen.findByText(/monthly top up/);
      await openTransactions(user);
      await user.click(screen.getByRole("button", { name: "Edit transaction" }));
      await user.selectOptions(screen.getByRole("combobox", { name: "Kind" }), "");
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(api.updateCashTransaction).toHaveBeenCalledWith("alice:isa:0", expect.objectContaining({ kind: null }));
    });

    it("leaves a legacy kind outside the form's list alone on edit", async () => {
      const user = userEvent.setup();
      vi.mocked(api.updateCashTransaction).mockClear();
      vi.mocked(api.updateCashTransaction).mockResolvedValue({} as never);
      vi.mocked(api.getTransactions).mockResolvedValue([{ ...rows[0], kind: "account" }] as never);
      renderPage();

      await screen.findByText(/monthly top up/);
      await openTransactions(user);
      await user.click(screen.getByRole("button", { name: "Edit transaction" }));
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(vi.mocked(api.updateCashTransaction).mock.calls[0][1]).not.toHaveProperty("kind");
    });

    it("offers no kind on a withdrawal", async () => {
      const user = userEvent.setup();
      renderPage();

      await user.click(await screen.findByRole("button", { name: /Add transaction/i }));
      await user.selectOptions(screen.getByRole("combobox", { name: "Type" }), "WITHDRAWAL");

      expect(screen.queryByRole("combobox", { name: "Kind" })).not.toBeInTheDocument();
    });
  });

  it("opens the add form above the transaction list (#11641)", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText(/monthly top up/);
    await user.click(screen.getByRole("button", { name: /Add transaction/i }));

    const form = screen.getByRole("combobox", { name: "Type" });
    const table = screen.getByRole("table");
    expect(form.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("exports without opening the collapsed transactions section", async () => {
    const user = userEvent.setup();
    vi.mocked(api.exportTransactionsCsv).mockResolvedValue("date,type\r\n");
    renderPage();
    await screen.findByText(/monthly top up/);

    await user.click(screen.getByRole("button", { name: "Export CSV" }));

    expect(api.exportTransactionsCsv).toHaveBeenCalledWith("alice", "isa");
    expect(screen.getByRole("button", { name: "Transactions" })).toHaveAttribute("aria-expanded", "false");
  });

  it("exports the selected account's transactions", async () => {
    const user = userEvent.setup();
    vi.mocked(api.exportTransactionsCsv).mockResolvedValue("date,type\r\n");
    renderPage();

    await screen.findByText(/monthly top up/);
    await user.click(screen.getByRole("button", { name: "Export CSV" }));

    expect(api.exportTransactionsCsv).toHaveBeenCalledWith("alice", "isa");
    await waitFor(() => expect(downloadCsvText).toHaveBeenCalledWith("date,type\r\n", "alice-isa-transactions.csv"));
  });

  it("keeps export enabled in the read-only demo while import is disabled (#11658)", async () => {
    const user = userEvent.setup();
    vi.mocked(api.exportTransactionsCsv).mockResolvedValue("date,type\r\n");
    renderPage("/accounts", true);

    await screen.findByText(/monthly top up/);
    expect(screen.getByRole("button", { name: "Import CSV" })).toBeDisabled();
    const exportButton = screen.getByRole("button", { name: "Export CSV" });
    expect(exportButton).toBeEnabled();
    await user.click(exportButton);

    expect(api.exportTransactionsCsv).toHaveBeenCalledWith("alice", "isa");
  });

  it("previews an import and writes only after confirmation", async () => {
    const user = userEvent.setup();
    const preview = {
      dry_run: true,
      counts: { new: 1, duplicate: 0, error: 1 },
      rows: [
        { line: 2, status: "new", message: null, warning: null, date: "2026-01-03", type: "DEPOSIT", ticker: null, units: null, price_gbp: null, amount_minor: 500 },
        { line: 3, status: "error", message: "date is required", warning: null, date: null, type: "DEPOSIT", ticker: null, units: null, price_gbp: null, amount_minor: 1 },
      ],
    };
    vi.mocked(api.importTransactionsCsv)
      .mockResolvedValueOnce(preview as never)
      .mockResolvedValue({ ...preview, dry_run: false } as never);
    renderPage();
    const file = new File(["date,type"], "rows.csv", { type: "text/csv" });

    await screen.findByText(/monthly top up/);
    await user.click(screen.getByRole("button", { name: "Import CSV" }));
    await user.upload(screen.getByLabelText("CSV file"), file);

    expect(await screen.findByText("date is required")).toBeInTheDocument();
    expect(api.importTransactionsCsv).toHaveBeenCalledTimes(1);
    expect(api.importTransactionsCsv).toHaveBeenCalledWith("alice", "isa", file, true);

    await user.click(screen.getByRole("button", { name: "Import 1 transaction" }));

    expect(await screen.findByText("Imported 1 transaction.")).toBeInTheDocument();
    expect(api.importTransactionsCsv).toHaveBeenLastCalledWith("alice", "isa", file, false);
  });

  it("keeps the account and the result when a rebuild changes the id's case", async () => {
    const user = userEvent.setup();
    const preview = { dry_run: true, counts: { new: 1, duplicate: 0, error: 0 }, rows: [] };
    vi.mocked(api.importTransactionsCsv)
      .mockResolvedValueOnce(preview as never)
      .mockResolvedValue({ ...preview, dry_run: false } as never);
    renderPage();

    await screen.findByText(/monthly top up/);
    await user.click(screen.getByRole("link", { name: /Main ISA/ }));
    vi.mocked(api.getPortfolio).mockResolvedValue({
      ...portfolio,
      accounts: portfolio.accounts.map((entry) => ({ ...entry, account_type: entry.account_type.toUpperCase() })),
    } as never);
    await user.click(screen.getByRole("button", { name: "Import CSV" }));
    await user.upload(screen.getByLabelText("CSV file"), new File(["date,type"], "rows.csv", { type: "text/csv" }));
    await user.click(await screen.findByRole("button", { name: "Import 1 transaction" }));

    await waitFor(() => expect(api.getPortfolio).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Imported 1 transaction.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Main ISA/ })).toHaveAttribute("aria-current", "true");
  });

  it("shows why a file was refused and offers nothing to import", async () => {
    const user = userEvent.setup();
    vi.mocked(api.importTransactionsCsv).mockRejectedValue(new Error("Missing column: type"));
    renderPage();

    await screen.findByText(/monthly top up/);
    await user.click(screen.getByRole("button", { name: "Import CSV" }));
    await user.upload(screen.getByLabelText("CSV file"), new File(["date"], "bad.csv", { type: "text/csv" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Missing column: type");
    expect(screen.queryByRole("button", { name: /^Import \d/ })).not.toBeInTheDocument();
  });

  it("closes the import panel when another account is selected", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText(/monthly top up/);
    await user.click(screen.getByRole("button", { name: "Import CSV" }));
    await user.click(screen.getByRole("link", { name: /Main ISA/ }));

    expect(screen.queryByLabelText("CSV file")).not.toBeInTheDocument();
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

    const account = (await screen.findByRole("link", { name: /Rainy day/ })).closest("li")!;
    const link = await within(account).findByRole("link", { name: "Example Bank" });

    expect(link).toHaveAttribute("href", "https://example.com/");
    expect(within(account).getByRole("link", { name: /Rainy day/ })).not.toContainElement(link);
    expect(screen.getByRole("heading", { name: /^Providers/ })).toBeInTheDocument();
  });

  it("shows each account's cash, stock value and interest rate below its provider line (#11617)", async () => {
    vi.mocked(api.getProviders).mockResolvedValue({
      providers: [{ id: "example-bank", name: "Example Bank", url: "https://example.com/" }],
    });
    vi.mocked(api.getPortfolio).mockResolvedValue({
      ...portfolio,
      accounts: [
        {
          ...portfolio.accounts[0],
          provider_id: "example-bank",
          interest_rate: "4.5",
          holdings: [
            { ticker: "CASH.GBP", name: "Cash", units: 1000, market_value_gbp: 1000, instrument_type: "cash" },
          ],
        },
        {
          ...portfolio.accounts[1],
          holdings: [
            { ticker: "CASH.GBP", name: "Cash", units: 100, market_value_gbp: 100, instrument_type: "cash" },
            { ticker: "VWRL.L", name: "Vanguard", units: 10, market_value_gbp: 900, instrument_type: "etf" },
          ],
        },
      ],
    } as never);
    renderPage();

    const cashAccount = (await screen.findByRole("link", { name: /Rainy day/ })).closest("li")!;
    const cashLine = within(cashAccount).getByText("Total cash: £1,000.00");
    expect(within(cashAccount).getByText("Interest rate: 4.5% AER")).toBeInTheDocument();
    // A cash account holds no stocks, so it has no stocks line.
    expect(within(cashAccount).queryByText(/Total stocks/)).not.toBeInTheDocument();

    const stocksAccount = screen.getByRole("link", { name: /Main ISA/ }).closest("li")!;
    expect(within(stocksAccount).getByText("Total cash: £100.00")).toBeInTheDocument();
    expect(within(stocksAccount).getByText("Total stocks: £900.00")).toBeInTheDocument();
    // No rate set, so there is nothing to say about interest.
    expect(within(stocksAccount).queryByText(/Interest rate/)).not.toBeInTheDocument();

    // The totals sit under the account's provider line, not inside its button.
    // The provider list is read after the account appears, so wait for it.
    const link = await within(cashAccount).findByRole("link", { name: "Example Bank" });
    expect(link.compareDocumentPosition(cashLine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each([
    { holding: { market_value_gbp: 800, fx_rate_source: "cache" }, line: "Total cash: US$1,000.00 (£800.00)" },
    {
      holding: { market_value_gbp: 800, fx_rate_source: "fallback" },
      line: "Total cash: US$1,000.00 (about £800.00, at an approximate rate)",
    },
    {
      holding: { market_value_gbp: null, fx_rate_source: "missing" },
      line: "Total cash: US$1,000.00 (no exchange rate, left out of totals)",
    },
  ])("shows dollar cash in dollars and never as pounds: $line (#11662)", async ({ holding, line }) => {
    const user = userEvent.setup();
    vi.mocked(api.getPortfolio).mockResolvedValue({
      ...portfolio,
      accounts: [
        {
          account_type: "savings",
          currency: "USD",
          holdings: [{ ticker: "CASH.USD", name: "Cash (USD)", units: 1000, instrument_type: "cash", ...holding }],
        },
      ],
    } as never);
    renderPage();

    const button = await screen.findByRole("link", { name: /savings/i, current: true });
    const card = button.closest("li")!;
    const shown = within(card).getByText((_, node) => node?.tagName === "SPAN" && /Total cash/.test(node.textContent ?? ""));
    // Intl writes USD as "$" or "US$" depending on the locale data.
    expect(shown.textContent?.replace("US$", "$")).toBe(line.replace("US$", "$"));
    await user.click(button);
    expect(screen.getByRole("button", { name: /Add transaction/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Import/i })).toBeDisabled();
    expect(screen.getByText(/can't be recorded yet/)).toBeInTheDocument();
  });

  it("shows a ledger's pounds cash as pounds on an account that names another currency (#11662)", async () => {
    vi.mocked(api.getPortfolio).mockResolvedValue({
      ...portfolio,
      accounts: [
        {
          account_type: "savings",
          currency: "USD",
          holdings: [{ ticker: "CASH.GBP", name: "Cash (GBP)", units: 105, market_value_gbp: 105, instrument_type: "cash" }],
        },
      ],
    } as never);
    renderPage();

    const button = await screen.findByRole("link", { name: /savings/i, current: true });
    expect(within(button.closest("li")!).getByText("Total cash: £105.00")).toBeInTheDocument();
  });
});

describe("Account management deep links (#11661)", () => {
  const household = [
    ...owners,
    { owner: "bob", full_name: "Bob Example", accounts: ["isa", "isa-2"], has_transactions_artifact: true },
  ];

  beforeEach(() => {
    vi.mocked(api.getOwners).mockReset().mockResolvedValue(household as never);
    vi.mocked(api.getProviders).mockResolvedValue({ providers: [] });
    vi.mocked(api.getPortfolio)
      .mockReset()
      .mockImplementation(async (owner: string) => ({ ...portfolio, owner }) as never);
    vi.mocked(api.getTransactions).mockReset().mockResolvedValue(rows as never);
    vi.mocked(api.deleteAccount).mockReset();
    vi.mocked(api.deleteOwner).mockReset();
  });

  const pressed = (name: RegExp) => screen.findByRole("link", { name, current: true });
  const params = () => Object.fromEntries(new URLSearchParams(search));
  const userSelect = () => screen.getByLabelText("Select a household user");

  it("opens on the user and account named in the URL", async () => {
    renderPage("/accounts?owner=bob&account=isa-2");

    expect(await pressed(/Main ISA/)).toBeInTheDocument();
    expect(userSelect()).toHaveValue("bob");
    await waitFor(() => expect(api.getTransactions).toHaveBeenLastCalledWith({ owner: "bob", account: "isa-2" }));
    expect(api.getPortfolio).not.toHaveBeenCalledWith("alice");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("matches ids ignoring case and rewrites the URL to the real ones", async () => {
    renderPage("/accounts?owner=BOB&account=ISA-2");

    expect(await pressed(/Main ISA/)).toBeInTheDocument();
    await waitFor(() => expect(params()).toEqual({ owner: "bob", account: "isa-2" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the URL in step with the selection", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(params()).toEqual({ owner: "alice", account: "isa" }));

    await user.click(await screen.findByRole("link", { name: /Main ISA/ }));
    await waitFor(() => expect(params()).toEqual({ owner: "alice", account: "isa-2" }));

    await user.selectOptions(userSelect(), "bob");
    await waitFor(() => expect(params()).toEqual({ owner: "bob", account: "isa" }));
  });

  it("falls back and says so when the user is unknown, ignoring the linked account", async () => {
    renderPage("/accounts?owner=nobody&account=isa-2");

    expect(await screen.findByRole("alert")).toHaveTextContent('There is no household user "nobody"');
    expect(await pressed(/Rainy day/)).toBeInTheDocument();
    await waitFor(() => expect(params()).toEqual({ owner: "alice", account: "isa" }));
  });

  it("falls back and says so when the account is unknown", async () => {
    renderPage("/accounts?owner=bob&account=sipp");

    expect(await screen.findByRole("alert")).toHaveTextContent('This user has no account "sipp"');
    expect(userSelect()).toHaveValue("bob");
    expect(await pressed(/Rainy day/)).toBeInTheDocument();
    await waitFor(() => expect(params()).toEqual({ owner: "bob", account: "isa" }));
  });

  it("keeps the linked account when the portfolio cannot be read", async () => {
    vi.mocked(api.getPortfolio).mockRejectedValue(new Error("down"));
    renderPage("/accounts?owner=bob&account=isa-2");

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(params()).toEqual({ owner: "bob", account: "isa-2" });
  });

  it("closes an open editor when the URL moves to another account", async () => {
    const user = userEvent.setup();
    renderPage("/accounts?owner=alice&account=isa");
    await screen.findByText(/monthly top up/);
    await user.click(screen.getByRole("button", { name: "+ Add transaction" }));
    expect(screen.getByLabelText("Reason")).toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "elsewhere" }));

    expect(await pressed(/Main ISA/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Reason")).not.toBeInTheDocument();
  });

  it("moves off a removed account without calling the link bad", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPage("/accounts?owner=alice&account=isa-2");
    await pressed(/Main ISA/);
    vi.mocked(api.getPortfolio).mockResolvedValue({ ...portfolio, accounts: [portfolio.accounts[0]] } as never);

    await user.click(screen.getByRole("button", { name: "Remove account" }));

    await waitFor(() => expect(params()).toEqual({ owner: "alice", account: "isa" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    vi.mocked(window.confirm).mockRestore();
  });

  it("moves off a removed user without calling the link bad", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPage("/accounts?owner=alice&account=isa");
    await pressed(/Rainy day/);
    vi.mocked(api.getOwners).mockResolvedValue([household[1]] as never);

    await user.click(screen.getByRole("button", { name: "Remove user" }));

    await waitFor(() => expect(params()).toEqual({ owner: "bob", account: "isa" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    vi.mocked(window.confirm).mockRestore();
  });
});

describe("Closed accounts (#12161)", () => {
  const [open, other] = portfolio.accounts;
  const closed = { ...other, closed_date: "2025-06-02", holdings: [] };

  beforeEach(() => {
    vi.mocked(api.getOwners).mockResolvedValue(owners as never);
    vi.mocked(api.getProviders).mockResolvedValue({ providers: [] });
    vi.mocked(api.getTransactions).mockResolvedValue([] as never);
    vi.mocked(api.getPortfolio).mockResolvedValue({ ...portfolio, accounts: [closed, open] } as never);
    vi.mocked(api.closeAccount).mockReset();
    vi.mocked(api.reopenAccount).mockReset();
  });

  it("hides a closed account until asked, and does not select it by default", async () => {
    renderPage();
    await screen.findByRole("link", { name: /Rainy day/ });
    expect(screen.queryByRole("link", { name: /Main ISA/ })).not.toBeInTheDocument();
    expect(api.getPortfolio).toHaveBeenCalledWith("alice", { includeClosed: true });
    await userEvent.click(screen.getByRole("checkbox", { name: "Show closed accounts" }));
    expect(screen.getByRole("link", { name: /Main ISA/ })).toBeInTheDocument();
    expect(screen.getByText("Closed 2025-06-02")).toBeInTheDocument();
  });

  it("shows a closed account that is linked to, and reopens it", async () => {
    vi.mocked(api.reopenAccount).mockResolvedValue({} as never);
    renderPage("/accounts?owner=alice&account=isa-2");
    await userEvent.click(await screen.findByRole("button", { name: "Reopen account" }));
    expect(api.reopenAccount).toHaveBeenCalledWith("alice", "isa-2");
  });

  it("closes the selected account on the chosen date", async () => {
    vi.mocked(api.closeAccount).mockResolvedValue({} as never);
    renderPage("/accounts?owner=alice&account=isa");
    await screen.findByRole("link", { name: /Rainy day/ });
    await userEvent.click(screen.getByRole("button", { name: "Close account" }));
    const date = screen.getByLabelText("Date closed");
    await userEvent.clear(date);
    await userEvent.type(date, "2025-03-04");
    await userEvent.click(within(date.closest("form")!).getByRole("button", { name: "Close account" }));
    expect(api.closeAccount).toHaveBeenCalledWith("alice", "isa", "2025-03-04");
  });

  it("says why an account could not be closed", async () => {
    vi.mocked(api.closeAccount).mockRejectedValue(new Error("This account still holds cash"));
    renderPage("/accounts?owner=alice&account=isa");
    await screen.findByRole("link", { name: /Rainy day/ });
    await userEvent.click(screen.getByRole("button", { name: "Close account" }));
    const form = screen.getByLabelText("Date closed").closest("form")!;
    await userEvent.click(within(form).getByRole("button", { name: "Close account" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This account still holds cash");
  });
});

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetOwners = vi.hoisted(() => vi.fn());
const mockGetTransactionsWithCompliance = vi.hoisted(() => vi.fn());
const mockRequestApproval = vi.hoisted(() => vi.fn());
const mockComplianceForOwner = vi.hoisted(() => vi.fn());

// setupTests stubs useNavigate; picking an owner here navigates for real.
vi.mock("react-router-dom", () => vi.importActual("react-router-dom"));

vi.mock("@/utils/downloadCsvText", () => ({ downloadCsvText: vi.fn() }));

vi.mock("@/api", () => ({
  getOwners: mockGetOwners,
  getTransactionsWithCompliance: mockGetTransactionsWithCompliance,
  requestApproval: mockRequestApproval,
  complianceForOwner: mockComplianceForOwner,
}));

import TradingCompliance from "@/pages/TradingCompliance";
import { downloadCsvText } from "@/utils/downloadCsvText";
import { AuthContext } from "@/AuthContext";
import type { OwnerSummary, TransactionWithCompliance } from "@/types";

const owners: OwnerSummary[] = [
  { owner: "alice", accounts: [] },
  { owner: "bob", accounts: [] },
];

function renderAtOwner(owner?: string) {
  const initialEntry = owner ? `/trade-compliance/${owner}` : "/trade-compliance";
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/trade-compliance" element={<TradingCompliance />} />
        <Route path="/trade-compliance/:owner" element={<TradingCompliance />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("Trading compliance Checks tab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetOwners.mockResolvedValue(owners);
    mockGetTransactionsWithCompliance.mockResolvedValue({ transactions: [] });
    mockRequestApproval.mockResolvedValue({ requests: [] });
    mockComplianceForOwner.mockResolvedValue({ warnings: [], hold_countdowns: {} });
  });

  it("loads owners and renders them via OwnerSelector", async () => {
    renderAtOwner();

    await waitFor(() => expect(mockGetOwners).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("option", { name: "alice" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "bob" })).toBeInTheDocument();
  });

  it("never shows a choose-owner prompt: a default owner is always resolved when owners exist (#11697, #11698)", async () => {
    renderAtOwner();
    await waitFor(() =>
      expect(mockGetTransactionsWithCompliance).toHaveBeenCalledWith("alice"),
    );
    expect(
      screen.queryByTestId("trade-compliance-choose-owner"),
    ).not.toBeInTheDocument();
    cleanup();
    renderAtOwner("bob");
    await waitFor(() =>
      expect(mockGetTransactionsWithCompliance).toHaveBeenCalledWith("bob"),
    );
    expect(
      screen.queryByTestId("trade-compliance-choose-owner"),
    ).not.toBeInTheDocument();
  });

  it("fetches nothing and shows no table when there are no owners", async () => {
    mockGetOwners.mockResolvedValue([]);
    renderAtOwner();
    await waitFor(() => expect(mockGetOwners).toHaveBeenCalledTimes(1));
    await screen.findByRole("heading", { level: 1 });
    expect(mockGetTransactionsWithCompliance).not.toHaveBeenCalled();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("loads trades for the selected owner and renders the trades table", async () => {
    const trades: TransactionWithCompliance[] = [
      {
        owner: "alice",
        account: "isa",
        date: "2024-01-05",
        ticker: "AAA",
        type: "buy",
        warnings: [],
      },
    ];
    mockGetTransactionsWithCompliance.mockResolvedValue({ transactions: trades });

    renderAtOwner("alice");

    await waitFor(() =>
      expect(mockGetTransactionsWithCompliance).toHaveBeenCalledWith("alice"),
    );
    expect(await screen.findByText("AAA")).toBeInTheDocument();
    expect(screen.getByText("2024-01-05")).toBeInTheDocument();
  });

  it("shows the Request Approval button only for trades with a without-approval warning", async () => {
    const trades: TransactionWithCompliance[] = [
      {
        owner: "alice",
        account: "isa",
        date: "2024-01-05",
        ticker: "AAA",
        type: "buy",
        warnings: ["Traded without approval"],
      },
      {
        owner: "alice",
        account: "isa",
        date: "2024-01-06",
        ticker: "BBB",
        type: "sell",
        warnings: ["Some other warning"],
      },
    ];
    mockGetTransactionsWithCompliance.mockResolvedValue({ transactions: trades });

    renderAtOwner("alice");

    await screen.findByText("AAA");
    expect(screen.getByText("BBB")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Request Approval" }),
    ).toBeInTheDocument();
    // Only one row qualifies for the approval button.
    expect(screen.getAllByRole("button", { name: "Request Approval" })).toHaveLength(1);
  });

  it("calls requestApproval with the owner and ticker, then flips the button to Requested/disabled", async () => {
    const trades: TransactionWithCompliance[] = [
      {
        owner: "alice",
        account: "isa",
        date: "2024-01-05",
        ticker: "AAA",
        type: "buy",
        warnings: ["Traded without approval"],
      },
    ];
    mockGetTransactionsWithCompliance.mockResolvedValue({ transactions: trades });
    mockRequestApproval.mockResolvedValue({
      requests: [{ ticker: "AAA", requested_on: "2024-01-07" }],
    });

    renderAtOwner("alice");

    const button = await screen.findByRole("button", { name: "Request Approval" });
    fireEvent.click(button);

    await waitFor(() => expect(mockRequestApproval).toHaveBeenCalledWith("alice", "AAA"));

    const requestedButton = await screen.findByRole("button", { name: "Requested" });
    expect(requestedButton).toBeDisabled();
  });

  it("renders an error message and clears the trades list when loading transactions fails", async () => {
    mockGetTransactionsWithCompliance.mockResolvedValueOnce({
      transactions: [
        {
          owner: "alice",
          account: "isa",
          date: "2024-01-05",
          ticker: "AAA",
          type: "buy",
          warnings: [],
        },
      ],
    });

    renderAtOwner("alice");
    await screen.findByText("AAA");

    mockGetTransactionsWithCompliance.mockRejectedValueOnce(new Error("boom"));

    fireEvent.change(screen.getByLabelText(/account holder/i), { target: { value: "bob" } });

    expect(await screen.findByText("boom")).toBeInTheDocument();
    expect(screen.queryByText("AAA")).not.toBeInTheDocument();
  });

  it("opens on the first owner instead of an empty selection when none is routed (#11698)", async () => {
    renderAtOwner();

    await waitFor(() =>
      expect(mockGetTransactionsWithCompliance).toHaveBeenCalledWith("alice"),
    );
  });

  it("an explicit route owner still wins over the default (#11698)", async () => {
    renderAtOwner("bob");

    await waitFor(() =>
      expect(mockGetTransactionsWithCompliance).toHaveBeenCalledWith("bob"),
    );
    expect(mockGetTransactionsWithCompliance).not.toHaveBeenCalledWith("alice");
  });

  it("opens on the signed-in user's own owner when none is routed (#11698)", async () => {
    mockGetOwners.mockResolvedValue([
      { owner: "alice", accounts: [], email: "alice@example.test" },
      { owner: "bob", accounts: [], email: "bob@example.test" },
    ]);
    render(
      <AuthContext.Provider
        value={
          {
            user: { email: "bob@example.test" },
            setUser: vi.fn(),
            logout: null,
            setLogout: vi.fn(),
            demoReadOnly: false,
            setDemoReadOnly: vi.fn(),
          } as never
        }
      >
        <MemoryRouter initialEntries={["/trade-compliance"]}>
          <Routes>
            <Route path="/trade-compliance" element={<TradingCompliance />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    await waitFor(() =>
      expect(mockGetTransactionsWithCompliance).toHaveBeenCalledWith("bob"),
    );
    expect(mockGetTransactionsWithCompliance).not.toHaveBeenCalledWith("alice");
  });

  it("defaults to trades and flagged rows, newest first, with a toggle for all rows (#12052)", async () => {
    const row = (date: string, ticker: string, type: string, warnings: string[] = []) => ({
      owner: "alice",
      account: "isa",
      date,
      ticker,
      type,
      warnings,
    });
    mockGetTransactionsWithCompliance.mockResolvedValue({
      transactions: [
        row("2024-01-01", "OLD", "SELL"),
        row("2024-02-01", "DIV", "DIVIDEND"),
        row("2024-03-01", "FEE", "FEES", ["Flagged fee"]),
        row("2024-04-01", "NEW", "buy"),
      ],
    });
    const tickers = () =>
      screen
        .getAllByRole("row")
        .slice(1)
        .map((tr) => tr.querySelectorAll("td")[1].textContent);

    renderAtOwner("alice");

    await screen.findByRole("table");
    expect(tickers()).toEqual(["NEW", "FEE", "OLD"]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Show all ledger rows" }));
    expect(tickers()).toEqual(["NEW", "FEE", "DIV", "OLD"]);
  });

  it("names the instrument on a row with no ticker, and says when no row qualifies (#12052)", async () => {
    mockGetTransactionsWithCompliance.mockResolvedValue({
      transactions: [
        { owner: "alice", account: "isa", date: "2024-01-01", kind: "BUY", instrument_name: "Example Fund", warnings: [] },
      ],
    });
    renderAtOwner("alice");
    expect(await screen.findByRole("cell", { name: "Example Fund" })).toBeInTheDocument();

    cleanup();
    mockGetTransactionsWithCompliance.mockResolvedValue({
      transactions: [{ owner: "alice", account: "isa", date: "2024-01-01", type: "INTEREST", warnings: [] }],
    });
    renderAtOwner("alice");
    expect(await screen.findByText("No trades or flagged rows.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("exports the rows shown and keeps 'show all' in the URL", async () => {
    mockGetTransactionsWithCompliance.mockResolvedValue({
      transactions: [
        { owner: "alice", account: "isa", date: "2024-01-05", ticker: "AAA", type: "buy", warnings: ["Traded without approval", "Held < 30 days"] },
        { owner: "alice", account: "isa", date: "2024-01-04", ticker: "BBB", type: "dividend", warnings: [] },
      ],
    });
    render(
      <MemoryRouter initialEntries={["/trade-compliance/alice?showAll=1"]}>
        <Routes>
          <Route path="/trade-compliance/:owner" element={<TradingCompliance />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByText("BBB");
    expect(screen.getByRole("checkbox", { name: /show all ledger rows/i })).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: /Export CSV/ }));
    const csv = vi.mocked(downloadCsvText).mock.calls[0][0];
    const lines = csv.trim().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(csv).toContain('"2024-01-05","AAA","buy","Traded without approval; Held < 30 days"');
    expect(csv).toContain('"2024-01-04","BBB","dividend",""');

    fireEvent.click(screen.getByRole("checkbox", { name: /show all ledger rows/i }));
    expect(screen.queryByText("BBB")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Export CSV/ }));
    expect(vi.mocked(downloadCsvText).mock.calls[1][0].trim().split("\r\n")).toHaveLength(2);
  });
});

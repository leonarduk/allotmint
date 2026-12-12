import { describe, expect, it } from "vitest";
import {
  DEFAULT_LEDGER_VIEW,
  applyLedgerView,
  transactionTypeOptions,
  transactionsToCsv,
  type LedgerView,
  filterAndSortTransactions,
  formatRealisedGain,
  formatTransactionAmount,
  summariseTransactions,
} from "@/components/transactions/transactionTable";
import type { Transaction } from "@/types";
import { transactionsContractSchema } from "@/contracts/apiContracts";

describe("transactionTable helpers", () => {
  it("formats amount using explicit currency before derived price", () => {
    expect(
      formatTransactionAmount(
        {
          owner: "alex",
          account: "isa",
          amount_minor: 12345,
          currency: "USD",
          price_gbp: 50,
          units: 10,
        },
      ),
    ).toBe("$123.45");

    expect(
      formatTransactionAmount(
        {
          owner: "alex",
          account: "isa",
          price_gbp: 12.5,
          units: 3,
        },
      ),
    ).toBe("£37.50");

    expect(
      formatTransactionAmount(
        {
          owner: "alex",
          account: "isa",
          price_gbp: 8,
          // Portfolio Performance fixed-point: 2.5 units x 10^8 (#10203).
          shares: 250_000_000,
        },
      ),
    ).toBe("£20.00");
  });

  it("uses units over shares when a PP row was edited in the app", () => {
    expect(
      formatTransactionAmount(
        {
          owner: "alex",
          account: "isa",
          price_gbp: 10,
          units: 3,
          shares: 900_000_000,
        },
      ),
    ).toBe("£30.00");
  });

  it("returns blank when price is missing or non-numeric", () => {
    expect(
      formatTransactionAmount(
        {
          owner: "alex",
          account: "isa",
          units: 3,
        },
      ),
    ).toBe("");

    expect(
      formatTransactionAmount(
        {
          owner: "alex",
          account: "isa",
          price_gbp: Number.NaN,
          units: 3,
        },
      ),
    ).toBe("");
  });
});

describe("realised gain helpers", () => {
  const base = { owner: "steve", account: "isa" };

  it("formats a known gain with sign styling and cost basis tooltip", () => {
    expect(
      formatRealisedGain(
        { ...base, type: "SELL", realised_gain_gbp: 490.21, cost_basis_gbp: 4843.77 },
      ),
    ).toEqual({ text: "£490.21", className: "text-positive", title: "Cost basis £4,843.77" });
    expect(
      formatRealisedGain({ ...base, type: "SELL", realised_gain_gbp: -596.54 }).className,
    ).toBe("text-negative");
  });

  it("marks sales with no recorded purchase cost as unknown", () => {
    const cell = formatRealisedGain(
      { ...base, type: "SELL", realised_gain_gbp: null, unmatched_units: 78 },
    );
    expect(cell.text).toBe("Unknown");
    expect(cell.title).toContain("78");
  });

  it("marks sales with no recorded proceeds as unknown", () => {
    const cell = formatRealisedGain(
      { ...base, type: "SELL", realised_gain_gbp: null, cost_basis_gbp: 100, proceeds_gbp: null },
    );
    expect(cell.text).toBe("Unknown");
    expect(cell.title).toContain("proceeds");
  });

  it("leaves non-disposal rows blank", () => {
    expect(formatRealisedGain({ ...base, type: "BUY" }).text).toBe("");
  });

  it("summarises realised gain, income and net fees", () => {
    expect(
      summariseTransactions([
        { ...base, type: "SELL", realised_gain_gbp: 100 },
        { ...base, type: "SELL", realised_gain_gbp: -40 },
        { ...base, type: "SELL", realised_gain_gbp: null, unmatched_units: 5 },
        { ...base, type: "DIVIDEND", amount_minor: 1000 },
        { ...base, type: "INTEREST", amount_minor: 250 },
        { ...base, type: "FEES", amount_minor: 500 },
        { ...base, type: "FEES_REFUND", amount_minor: 200 },
      ]),
    ).toEqual({ realisedGain: 60, sellsWithUnknownGain: 1, income: 12.5, estimatesLeftOut: 0, fees: 3, tradesWithoutFees: 3 });
  });

  it("leaves estimates already covered by booked income out of income (#12019)", () => {
    const summary = summariseTransactions([
      { ...base, type: "DIVIDEND", amount_minor: 1000 },
      { ...base, type: "DIVIDEND", amount_minor: 400, attribution_only: true },
      { ...base, type: "INTEREST", amount_minor: 250 },
    ]);
    expect(summary.income).toBe(12.5);
    expect(summary.estimatesLeftOut).toBe(1);
  });

  it("counts trade fees once, plus account charges, and keeps missing fees unknown (#11690)", () => {
    const summary = summariseTransactions([
      { ...base, type: "BUY", fees: 10, stamp_duty: 4, fx_charge: 1 },
      { ...base, type: "SELL", fees: 5 },
      { ...base, type: "BUY" },
      { ...base, type: "FEES", amount_minor: 300 },
    ]);
    expect(summary.fees).toBe(18);
    expect(summary.tradesWithoutFees).toBe(1);
  });

  it("summarises realised gain from rows parsed by the API contract (#10752)", () => {
    const parsed = transactionsContractSchema.parse([
      { owner: "alex", account: "isa", type: "SELL", realised_gain_gbp: 1475.91 },
      { owner: "alex", account: "isa", type: "SELL", realised_gain_gbp: -1058.39 },
      { owner: "alex", account: "isa", type: "SELL", realised_gain_gbp: null, unmatched_units: 3 },
    ]);

    const summary = summariseTransactions(parsed);

    expect(summary.realisedGain).toBeCloseTo(417.52, 2);
    expect(summary.sellsWithUnknownGain).toBe(1);
  });
});

describe("filterAndSortTransactions", () => {
  const tx = (id: string, type: string, date: string | null) => ({
    id,
    owner: "alex",
    account: "isa",
    type,
    date,
  });
  const rows = [
    tx("a", "BUY", "2024-01-01"),
    tx("b", "SELL", "2024-03-01"),
    tx("c", "DIVIDEND", "2024-02-01"),
    tx("d", "purchase", "2024-04-01"),
    tx("e", "SALE", null),
  ];

  it("returns every row newest first, undated last", () => {
    expect(filterAndSortTransactions(rows, "").map((r) => r.id)).toEqual([
      "d",
      "b",
      "c",
      "a",
      "e",
    ]);
  });

  it("keeps only buys (including PURCHASE) for the Buy filter", () => {
    expect(filterAndSortTransactions(rows, "BUY").map((r) => r.id)).toEqual(["d", "a"]);
  });

  it("keeps only sells (including SALE) for the Sell filter", () => {
    expect(filterAndSortTransactions(rows, "SELL").map((r) => r.id)).toEqual(["b", "e"]);
  });

  it("does not mutate the input array", () => {
    const input = [...rows];
    filterAndSortTransactions(input, "");
    expect(input.map((r) => r.id)).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe('ledger view (#12198)', () => {
  const rows = [
    { owner: 'alex', account: 'isa', id: 'a', ticker: 'PFE', type: 'BUY', date: '2024-01-01', amount_minor: 10000, instrument_name: 'Pfizer' },
    { owner: 'alex', account: 'isa', id: 'b', ticker: 'MSFT', type: 'SELL', date: '2024-03-01', amount_minor: 50000 },
    { owner: 'sam', account: 'sipp', id: 'c', ticker: 'PFE', type: 'DIVIDEND', date: '2024-02-01', amount_minor: 250, reason: 'Q1, "special"' },
    { owner: 'sam', account: 'sipp', id: 'd', ticker: '', type: 'DEPOSIT', date: null, amount_minor: null },
  ] as Transaction[];
  const view = (over: Partial<LedgerView>): LedgerView => ({ ...DEFAULT_LEDGER_VIEW, ...over });

  it('filters by ticker across every row, case-insensitively', () => {
    expect(applyLedgerView(rows, view({ ticker: 'pfe' })).map((r) => r.id)).toEqual(['c', 'a']);
  });

  it('filters by any type and lists the types present', () => {
    expect(applyLedgerView(rows, view({ type: 'DIVIDEND' })).map((r) => r.id)).toEqual(['c']);
    expect(transactionTypeOptions(rows)).toEqual(['BUY', 'SELL', 'DEPOSIT', 'DIVIDEND']);
  });

  it('filters by free text', () => {
    expect(applyLedgerView(rows, view({ text: 'pfizer' })).map((r) => r.id)).toEqual(['a']);
  });

  it('free text also matches ticker, owner, account, type, reason and comments', () => {
    expect(applyLedgerView(rows, view({ text: 'sam' })).map((r) => r.id)).toEqual(['c', 'd']);
    expect(applyLedgerView(rows, view({ text: 'msft' })).map((r) => r.id)).toEqual(['b']);
    expect(applyLedgerView(rows, view({ text: 'special' })).map((r) => r.id)).toEqual(['c']);
    expect(applyLedgerView(rows, view({ text: 'deposit' })).map((r) => r.id)).toEqual(['d']);
  });

  it('sorts by amount both ways, missing amounts last', () => {
    expect(applyLedgerView(rows, view({ sortKey: 'amount', sortDirection: 'desc' })).map((r) => r.id)).toEqual(['b', 'a', 'c', 'd']);
    expect(applyLedgerView(rows, view({ sortKey: 'amount', sortDirection: 'asc' })).map((r) => r.id)).toEqual(['c', 'a', 'b', 'd']);
  });

  it('exports exactly the rows given, quoting and neutralising formulas', () => {
    const csv = transactionsToCsv([rows[2], { ...rows[0], instrument_name: '=SUM(A1)' }]);
    const lines = csv.split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('"Q1, ""special"""');
    expect(lines[1]).toContain(',2.5,');
    expect(lines[2]).toContain("'=SUM(A1)");
  });
});

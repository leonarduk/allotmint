import { afterEach, describe, expect, it, vi } from "vitest";

import { getGroupPortfolio, getOwners, getPortfolio } from "@/api";

const account = (type: string, extra: object = {}) => ({
  account_type: type,
  currency: "GBP",
  value_estimate_gbp: 0,
  holdings: [],
  ...extra,
});
const accounts = [account("isa", { closed_date: "2025-06-02" }), account("sipp")];

const respond = (body: unknown) =>
  vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
  );

describe("closed accounts are left out of current views (#12161)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("drops their ids from the owner list but names them", async () => {
    respond([
      {
        owner: "alice",
        full_name: "Alice Example",
        accounts: ["ISA", "sipp"],
        closed_accounts: { isa: "2025-06-02" },
        has_transactions_artifact: false,
      },
    ]);
    const [alice] = await getOwners();
    expect(alice.accounts).toEqual(["sipp"]);
    expect(alice.closed_accounts).toEqual({ isa: "2025-06-02" });
  });

  const totals = { as_of: "2026-01-01", total_value_estimate_gbp: 0, accounts };

  it("drops them from an owner portfolio unless asked for", async () => {
    respond({ ...totals, owner: "alice", trades_this_month: 0, trades_remaining: 0 });
    expect((await getPortfolio("alice")).accounts.map((a) => a.account_type)).toEqual(["sipp"]);
    expect((await getPortfolio("alice", { includeClosed: true })).accounts).toHaveLength(2);
  });

  it("keeps an account that was still open on the past date asked for", async () => {
    respond({ ...totals, owner: "alice", trades_this_month: 0, trades_remaining: 0 });
    const types = async (asOf: string) => (await getPortfolio("alice", { asOf })).accounts.map((a) => a.account_type);
    expect(await types("2025-06-01")).toEqual(["isa", "sipp"]);
    expect(await types("2025-06-02")).toEqual(["sipp"]);
  });

  it("drops them from a group portfolio", async () => {
    respond({ ...totals, slug: "all", name: "All", members: ["alice"], members_summary: [], subtotals_by_account_type: {} });
    const types = async (opts?: { asOf?: string; includeClosed?: boolean }) =>
      (await getGroupPortfolio("all", opts)).accounts.map((a) => a.account_type);
    expect(await types()).toEqual(["sipp"]);
    expect(await types({ asOf: "2025-06-01" })).toEqual(["isa", "sipp"]);
    expect(await types({ includeClosed: true })).toEqual(["isa", "sipp"]);
  });
});

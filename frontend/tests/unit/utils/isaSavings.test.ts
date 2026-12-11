import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../src/api", () => ({ getPortfolio: vi.fn() }));

import * as api from "../../../src/api";
import { countsAsSavings, isaSavings } from "../../../src/utils/isaSavings";
import { nonPensionSavings } from "../../../src/utils/nonPensionSavings";

const account = (account_type: string, value: number) => ({
  account_type,
  value_estimate_gbp: value,
  holdings: [],
});

describe("isaSavings", () => {
  it("starts from the same total as the household snapshot (ISA plus non-ISA savings, excluding a child's Junior ISA)", async () => {
    const accounts = [
      account("ISA", 10000),
      account("Savings", 2500),
      account("SIPP", 50000),
      account("jisa", 700),
    ];
    vi.mocked(api.getPortfolio).mockResolvedValue({ accounts } as never);
    const result = await isaSavings(["alex"]);
    expect(result).toMatchObject({ total: 12500 });
    expect(result).toMatchObject({
      total:
        nonPensionSavings(accounts as never).total -
        accounts[3].value_estimate_gbp,
    });
    // The accounts reported are exactly the ones added into the total (#12098).
    if ("error" in result) throw new Error(result.error);
    expect(result.accounts?.map((a) => [a.owner, a.account_type, a.value_gbp])).toEqual([
      ["alex", "ISA", 10000],
      ["alex", "Savings", 2500],
    ]);
  });
});

describe("countsAsSavings (#12079)", () => {
  // The same list the backend's verdict ledger is tested against, so payments
  // into savings are never counted as market moves.
  const { counts_as_savings: kinds } = JSON.parse(
    readFileSync(
      resolve(process.cwd(), "../tests/data/savings_account_kinds.json"),
      "utf-8"
    )
  ) as { counts_as_savings: Record<string, boolean> };

  it.each(Object.entries(kinds))("%j counts as savings: %s", (kind, expected) => {
    expect(countsAsSavings(kind)).toBe(expected);
  });
});

import { describe, expect, it } from "vitest";

import type { Transaction } from "@/types";
import { newestFirst } from "@/utils/transactionOrder";

const tx = (id: string, date: string | null): Transaction => ({ owner: "o", account: "a", id, date });

describe("newestFirst", () => {
  it("orders by date descending", () => {
    const rows = [tx("a", "2024-01-01"), tx("b", "2024-03-01"), tx("c", "2024-02-01")];
    expect(newestFirst(rows).map((r) => r.id)).toEqual(["b", "c", "a"]);
  });

  it("puts the later ledger entry first on the same date", () => {
    const rows = [tx("a", "2024-01-01"), tx("b", "2024-01-01"), tx("c", "2024-01-01")];
    expect(newestFirst(rows).map((r) => r.id)).toEqual(["c", "b", "a"]);
  });

  it("sorts undated rows last and does not mutate the input", () => {
    const rows = [tx("a", null), tx("b", "2024-01-01")];
    expect(newestFirst(rows).map((r) => r.id)).toEqual(["b", "a"]);
    expect(rows.map((r) => r.id)).toEqual(["a", "b"]);
  });
});

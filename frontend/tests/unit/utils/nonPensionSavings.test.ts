import { describe, it, expect } from "vitest";
import type { Account } from "@/types";
import { nonPensionSavings, savingsRunwayMonths } from "@/utils/nonPensionSavings";

const account = (
  account_type: string,
  value_estimate_gbp: number,
  holdings: Account["holdings"] = [],
): Account => ({ account_type, currency: "GBP", value_estimate_gbp, holdings });

describe("nonPensionSavings", () => {
  it("sums the accounts outside the forecast and excludes DC and DB pensions", () => {
    const result = nonPensionSavings([
      account("isa", 1000),
      account("savings", 250.5),
      account("sipp", 50000),
      account("nhs-db-pension", 9999),
    ]);
    expect(result.total).toBe(1250.5);
    expect(result.unvalued).toEqual([]);
  });

  it("flags an account holding cash with no pound value as partial", () => {
    const usd = {
      ticker: "CASH.USD",
      units: 100,
      market_value_gbp: null,
    } as unknown as Account["holdings"][number];
    const result = nonPensionSavings([account("savings", 40, [usd])]);
    expect(result.total).toBe(40);
    expect(result.unvalued).toEqual(["savings"]);
  });

  it("flags an unpriced holding with no units, but not a zero-unit placeholder", () => {
    const h = (units?: number) =>
      ({ ticker: "CASH.EUR", units, market_value_gbp: null }) as unknown as Account["holdings"][number];
    expect(nonPensionSavings([account("savings", 0, [h(undefined)])]).unvalued).toEqual(["savings"]);
    expect(nonPensionSavings([account("savings", 0, [h(0)])]).unvalued).toEqual([]);
  });

  it("flags an account with no pound value of its own as partial", () => {
    const missing = { account_type: "savings", currency: "GBP", holdings: [] } as unknown as Account;
    const result = nonPensionSavings([missing]);
    expect(result.total).toBe(0);
    expect(result.unvalued).toEqual(["savings"]);
  });

  it("is zero with no other accounts", () => {
    expect(nonPensionSavings([account("sipp", 5)]).total).toBe(0);
  });
});

describe("savingsRunwayMonths", () => {
  it("divides savings by the monthly budget in whole months", () => {
    expect(savingsRunwayMonths(10000, 3000)).toBe(3);
  });
  it("never reports a negative runway", () => {
    expect(savingsRunwayMonths(-500, 1000)).toBe(0);
  });
  it("has no runway without a budget", () => {
    expect(savingsRunwayMonths(10000, undefined)).toBeUndefined();
    expect(savingsRunwayMonths(10000, 0)).toBeUndefined();
  });
});

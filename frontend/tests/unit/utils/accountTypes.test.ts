import { describe, expect, it } from "vitest";
import {
  accountTypeLabel,
  countsTowardPensionForecast,
  isTaxShelteredAccount,
  pensionAccountKind,
  sharedAccountNames,
} from "@/utils/accountTypes";

describe("sharedAccountNames", () => {
  it("lists each distinct name once, ignoring how the id is cased", () => {
    const owners = [
      { accounts: ["sipp"], account_labels: { sipp: "Junior SIPP" } },
      { accounts: ["SIPP"], account_labels: { SIPP: "Example SIPP" } },
      { accounts: ["sipp"], account_labels: { sipp: "Example SIPP" } },
    ];
    expect(sharedAccountNames(owners, ["sipp"])).toEqual({
      sipp: "Junior SIPP / Example SIPP",
    });
  });

  it("shows the type label for an owner who has not named the account", () => {
    const owners = [
      { accounts: ["sipp", "gia"], account_labels: { sipp: "Junior SIPP" } },
      { accounts: ["sipp", "gia"], account_labels: null },
    ];
    expect(sharedAccountNames(owners, ["sipp", "gia"])).toEqual({
      sipp: "Junior SIPP / SIPP",
    });
  });
});

describe("accountTypeLabel", () => {
  it("renders known account_type slugs as their display label, not the raw slug", () => {
    expect(accountTypeLabel("isa")).toBe("ISA");
    expect(accountTypeLabel("sipp")).toBe("SIPP");
    expect(accountTypeLabel("gia")).toBe("GIA");
    expect(accountTypeLabel("jisa")).toBe("JISA");
    expect(accountTypeLabel("lisa")).toBe("LISA");
  });

  it("is case-insensitive and trims whitespace", () => {
    expect(accountTypeLabel("SIPP")).toBe("SIPP");
    expect(accountTypeLabel("  isa  ")).toBe("ISA");
  });

  // #7211 constraint: account-type handling must not assume ISA/SIPP are
  // the only two types -- an unknown slug should still fail safe to a
  // readable label rather than the raw lowercase string.
  it("falls back to a title-cased version of an unknown account_type slug", () => {
    expect(accountTypeLabel("brokerage")).toBe("Brokerage");
    expect(accountTypeLabel("workplace-sipp")).toBe("Workplace Sipp");
    expect(accountTypeLabel("joint_account")).toBe("Joint Account");
  });
});

describe("countsTowardPensionForecast", () => {
  // Mirrors backend/common/pension.py's DEFINED_CONTRIBUTION_ACCOUNT_TOKENS
  // + dc_pension_pot_gbp: the slug's words are matched, not the whole string.
  // See tests/backend/common/test_pension.py for the backend side of this
  // same contract.
  it("matches account_type by word, like the backend", () => {
    expect(countsTowardPensionForecast("sipp")).toBe(true);
    expect(countsTowardPensionForecast("kz:sipp")).toBe(true);
    expect(countsTowardPensionForecast("workplace-sipp")).toBe(true);
  });

  it("is case-insensitive and trims whitespace", () => {
    expect(countsTowardPensionForecast("SIPP")).toBe(true);
    expect(countsTowardPensionForecast("  Sipp  ")).toBe(true);
  });

  // #11572: a workplace or personal pension typed "pension" is a defined
  // contribution pot. It used to be left out, so the pot started at £0.
  it("counts a workplace or personal pension", () => {
    expect(countsTowardPensionForecast("pension")).toBe(true);
    expect(countsTowardPensionForecast("personal-pension")).toBe(true);
    expect(countsTowardPensionForecast("workplace pension")).toBe(true);
  });

  it("never counts a defined benefit scheme as pot value", () => {
    expect(countsTowardPensionForecast("db-pension")).toBe(false);
    expect(countsTowardPensionForecast("defined-benefit")).toBe(false);
    expect(countsTowardPensionForecast("final-salary-pension")).toBe(false);
    expect(pensionAccountKind("db-pension")).toBe("defined-benefit");
  });

  it("does not match non-pension account types, including unknown ones", () => {
    expect(countsTowardPensionForecast("isa")).toBe(false);
    expect(countsTowardPensionForecast("gia")).toBe(false);
    expect(countsTowardPensionForecast("cash")).toBe(false);
    expect(countsTowardPensionForecast("savings")).toBe(false);
    // Unknown type: fails safe to "does not count" rather than accidentally
    // matching via `Set.has` type coercion or similar.
    expect(countsTowardPensionForecast("brokerage")).toBe(false);
  });
});

describe("pensionAccountKind", () => {
  it("separates pots, income promises and everything else", () => {
    expect(pensionAccountKind("sipp")).toBe("defined-contribution");
    expect(pensionAccountKind("personal-pension")).toBe("defined-contribution");
    expect(pensionAccountKind("final-salary-pension")).toBe("defined-benefit");
    expect(pensionAccountKind("isa")).toBe("other");
  });
});

describe("isTaxShelteredAccount", () => {
  it("treats ISA and pension wrappers as sheltered, including prefixed slugs", () => {
    for (const type of [
      "isa",
      "stocks-isa",
      "jisa",
      "lisa",
      "sipp",
      "workplace-sipp",
      "kz:sipp",
      "pension",
      "  SIPP  ",
    ]) {
      expect(isTaxShelteredAccount(type)).toBe(true);
    }
  });

  it("treats GIA and unknown account types as taxable", () => {
    for (const type of ["gia", "general", "brokerage", "cash", "ltd", "visa"]) {
      expect(isTaxShelteredAccount(type)).toBe(false);
    }
  });
});

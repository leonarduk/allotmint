import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, it, expect } from "vitest";
import {
  PortfolioSummary,
  computePortfolioTotals,
} from "@/components/PortfolioSummary";
import {
  dayGainFigure,
  selectYearGain,
  toGroupYear,
  toOwnerYear,
  type GainFigure,
} from "@/lib/gainPeriod";
import type { Account, Holding } from "@/types";

function holding(overrides: Partial<Holding>): Holding {
  return {
    ticker: "ABC.L",
    name: "Test Holding",
    units: 10,
    market_value_gbp: 100,
    cost_basis_gbp: 80,
    effective_cost_basis_gbp: 80,
    gain_gbp: 20,
    gain_pct: 25,
    cost_basis_source: "book",
    ...overrides,
  };
}

function account(holdings: Holding[]): Account {
  const value_estimate_gbp = holdings.reduce(
    (sum, h) => sum + (h.market_value_gbp ?? 0),
    0,
  );
  return {
    account_type: "ISA",
    currency: "GBP",
    value_estimate_gbp,
    holdings,
  };
}

const GAIN: Record<"1d" | "1y", GainFigure> = {
  "1d": { status: "ok", gbp: -12, pct: -0.5, since: null },
  "1y": { status: "ok", gbp: 340, pct: 8, since: null, timeWeighted: true },
};

function renderSummary(accounts: Account[], gain = GAIN) {
  return render(<PortfolioSummary totals={computePortfolioTotals(accounts)} gain={gain} />);
}

const card = (label: string) => screen.getByText(label).parentElement!;

beforeEach(() => window.localStorage.clear());

describe("computePortfolioTotals", () => {
  it("splits cash from stock and sums the day change", () => {
    const totals = computePortfolioTotals([
      account([
        holding({ ticker: "AAA.L", market_value_gbp: 100, day_change_gbp: 3 }),
        holding({ ticker: "CASH.GBP", instrument_type: "cash", market_value_gbp: 50 }),
      ]),
    ]);
    expect(totals).toMatchObject({ totalStockValue: 100, totalCash: 50, totalDayChange: 3 });
  });
});

describe("gain/loss card (#11953)", () => {
  const accounts = [account([holding({})])];

  it("defaults to 1 year, with the amount and percentage", () => {
    renderSummary(accounts);
    const gain = card("Gain/loss (1 year)");
    expect(gain).toHaveTextContent("£340.00");
    expect(gain).toHaveTextContent("(8.00% time-weighted)");
    expect(screen.getByRole("button", { name: "1 year" })).toHaveAttribute("aria-pressed", "true");
  });

  it("toggles to 1 day and remembers the choice", () => {
    const first = renderSummary(accounts);
    fireEvent.click(screen.getByRole("button", { name: "1 day" }));
    expect(card("Gain/loss (1 day)")).toHaveTextContent("-£12.00");
    expect(window.localStorage.getItem("gainCardPeriod")).toBe("1d");
    first.unmount();

    renderSummary(accounts);
    expect(card("Gain/loss (1 day)")).toHaveTextContent("(-0.50%)");
  });

  it("shows no figure, and says why, when unavailable", () => {
    renderSummary(accounts, { ...GAIN, "1y": { status: "unavailable", reason: "noLedger" } });
    const gain = card("Gain/loss (1 year)");
    expect(gain).toHaveTextContent("—");
    expect(gain).toHaveTextContent("No transaction history");
    expect(gain).not.toHaveTextContent("£");
  });

  it("says when the history is shorter than the year", () => {
    renderSummary(accounts, {
      ...GAIN,
      "1y": { status: "ok", gbp: 5, pct: 1, since: "2026-05-01" },
    });
    expect(
      screen.getByText("Since 2026-05-01, when the transaction history starts"),
    ).toBeInTheDocument();
  });
});

describe("gain figures", () => {
  const day = {
    totalValue: 1010,
    totalDayChange: 10,
    hasDayChange: true,
    hasUnpricedHoldings: false,
  };

  it("takes the 1 day figure from the day change", () => {
    expect(dayGainFigure(day)).toEqual({ status: "ok", gbp: 10, pct: 1, since: null });
    expect(dayGainFigure({ ...day, hasDayChange: false })).toEqual({
      status: "unavailable",
      reason: "noDayData",
    });
    expect(dayGainFigure({ ...day, hasUnpricedHoldings: true })).toEqual({
      status: "unavailable",
      reason: "unpriced",
    });
  });

  it("takes the 1 year figure from the ledger rebuild", () => {
    expect(selectYearGain(false, { fraction: 0.154, period_gain_gbp: 200 })).toEqual({
      status: "ok",
      gbp: 200,
      pct: 15.4,
      since: null,
      timeWeighted: true,
    });
  });

  // gbp / starting value is not this %, so the card has to name the basis (#12016).
  it.each([
    ["group", toGroupYear({ time_weighted_return: 0.1, period_gain_gbp: 20 })],
    ["owner", toOwnerYear({ total_return_pct: 0.1, period_gain_gbp: 20 })],
  ])("shows the %s time-weighted return, labelled as such", (_scope, year) => {
    renderSummary([account([holding({})])], { ...GAIN, "1y": selectYearGain(false, year) });
    expect(card("Gain/loss (1 year)")).toHaveTextContent("£20.00(10.00% time-weighted)");
  });

  it("reads an owner's total_return_pct as a fraction", () => {
    const year = toOwnerYear({ total_return_pct: 0.05, period_gain_gbp: 20 });
    expect(selectYearGain(false, year)).toMatchObject({ status: "ok", pct: 5 });
  });

  it("gives a partial group no year figure, as the sentence does", () => {
    const year = toGroupYear({ time_weighted_return: 0.1, partial: true, period_gain_gbp: 5 });
    expect(selectYearGain(false, year)).toEqual({
      status: "unavailable",
      reason: "missingMembers",
    });
  });

  it.each([
    ["loading", false, undefined, { status: "loading" }],
    ["a failed request", false, null, { status: "unavailable", reason: "loadFailed" }],
    [
      "a partial history",
      false,
      { fraction: 0.1, period_gain_unavailable_reason: "partial_history" as const },
      { status: "unavailable", reason: "partialHistory" },
    ],
    [
      "an implausible return",
      false,
      { fraction: 40, period_gain_gbp: 1 },
      { status: "unavailable", reason: "implausible" },
    ],
    [
      "an account filter",
      true,
      { fraction: 0.1, period_gain_gbp: 1 },
      { status: "unavailable", reason: "accountFilter" },
    ],
  ])("reports %s", (_name, filtered, year, expected) => {
    expect(selectYearGain(filtered, year)).toEqual(expected);
  });
});

describe("missing FX rate (#9730)", () => {
  const noFx = (ticker: string) =>
    holding({ ticker, market_value_gbp: null, fx_rate_source: "missing" });

  it("notes the holdings left out of the total value", () => {
    renderSummary([account([holding({}), noFx("7203.T")])]);
    expect(card("Total value")).toHaveTextContent("Excludes 1 holding with no FX rate");
  });

  it("ignores cash, which carries no FX rate source", () => {
    const totals = computePortfolioTotals([
      account([
        holding({
          ticker: "CASH.USD",
          instrument_type: "Cash",
          market_value_gbp: null,
          fx_rate_source: "missing",
        }),
      ]),
    ]);
    expect(totals.missingFxHoldingCount).toBe(0);
  });
});

describe("overdrawn cash (#11891)", () => {
  const cash = (v: number) =>
    holding({
      ticker: "CASH.GBP",
      instrument_type: "cash",
      market_value_gbp: v,
      cost_basis_gbp: 0,
      effective_cost_basis_gbp: 0,
      gain_gbp: 0,
    });

  it("reports negative cash balances and explains them on the cash card", () => {
    const totals = computePortfolioTotals([account([cash(500)]), account([cash(-120)])]);
    expect(totals.totalCash).toBe(380);
    expect(totals.overdrawnCashGbp).toBe(-120);
    render(<PortfolioSummary totals={totals} gain={GAIN} />);
    expect(screen.getByText(/negative \(overdrawn\) cash/)).toBeInTheDocument();
  });

  it("shows no overdrawn note when no cash is negative", () => {
    const totals = computePortfolioTotals([account([cash(500)])]);
    expect(totals.overdrawnCashGbp).toBe(0);
    render(<PortfolioSummary totals={totals} gain={GAIN} />);
    expect(screen.queryByText(/overdrawn/)).toBeNull();
  });
});

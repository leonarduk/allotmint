import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
  InstrumentAllocationPanel,
  LookThroughCoverageNote,
  LookThroughHoldingsTable,
} from "@/components/LookThrough";
import { foldWeightRows, lookThroughSourceName } from "@/lib/lookThrough";
import { configContext, type ConfigContextValue } from "@/ConfigContext";
import type { LookThroughExposure, LookThroughHolding } from "@/types";

const configWith = (relativeViewEnabled: boolean) =>
  ({
    relativeViewEnabled,
    tabs: {},
    theme: "system",
    reportingCurrency: "GBP",
    refreshConfig: async () => {},
    setRelativeViewEnabled: () => {},
  }) as unknown as ConfigContextValue;
import * as api from "@/api";
import type { InstrumentAllocation } from "@/types";

vi.mock("@/api", () => ({ getInstrumentAllocation: vi.fn(), refreshInstrumentLookThrough: vi.fn() }));
const mockGetAllocation = vi.mocked(api.getInstrumentAllocation);
const mockRefresh = vi.mocked(api.refreshInstrumentLookThrough);

const allocation = (overrides: Partial<InstrumentAllocation> = {}): InstrumentAllocation => ({
  ticker: "MINV.L",
  name: "iShares Edge MSCI World Minimum Volatility",
  kind: "fund",
  source: "morningstar",
  source_url: "https://global.morningstar.com/en-gb/search?query=IE00B8FHGS14",
  as_of: "2026-10-05",
  fetched: "2026-10-07",
  holdings_count: 380,
  asset_mix: { equity: 99.5, cash: 0.5 },
  countries: [
    { label: "United States", weight_pct: 66.2 },
    { label: "Japan", weight_pct: 11.1 },
  ],
  sectors: [{ label: "Information Technology", weight_pct: 24.6 }],
  top_holdings: [
    { name: "Microsoft Corp", isin: "US5949181045", weight_pct: 1.46, country: "United States", sector: "Information Technology" },
  ],
  ...overrides,
});

describe("InstrumentAllocationPanel (#9974)", () => {
  beforeEach(() => {
    mockGetAllocation.mockReset();
    mockRefresh.mockReset();
  });

  it("shows a fund's countries, sectors and top holdings with its data source", async () => {
    mockGetAllocation.mockResolvedValueOnce(allocation());

    render(<InstrumentAllocationPanel ticker="MINV.L" />);

    const countries = await screen.findByRole("table", { name: "Countries" });
    expect(within(countries).getByText("United States")).toBeInTheDocument();
    expect(within(countries).getByText("66.2%")).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Sectors" })).toHaveTextContent("Information Technology");
    const top = screen.getByRole("table", { name: "Top holdings" });
    expect(within(top).getByText("Microsoft Corp")).toBeInTheDocument();
    expect(screen.getByTestId("instrument-allocation-source")).toHaveTextContent(
      "portfolio as of 2026-10-05 (380 holdings)",
    );
    const provenance = screen.getByTestId("instrument-allocation-provenance");
    expect(within(provenance).getByRole("link", { name: "Morningstar" })).toHaveAttribute(
      "href",
      "https://global.morningstar.com/en-gb/search?query=IE00B8FHGS14",
    );
    expect(provenance).toHaveTextContent("last updated 2026-10-07");
    expect(screen.getByText(/top holdings shown make up 1.5%/)).toBeInTheDocument();
    expect(mockGetAllocation).toHaveBeenCalledWith("MINV.L", expect.any(AbortSignal));
  });

  it("explains a single share is all in its own country and sector", async () => {
    mockGetAllocation.mockResolvedValueOnce(
      allocation({
        kind: "security",
        source: null,
        countries: [{ label: "United Kingdom", weight_pct: 100 }],
        sectors: [{ label: "Health Care", weight_pct: 100 }],
        top_holdings: [{ name: "GSK plc", isin: "GB00BN7SWP63", weight_pct: 100 }],
      }),
    );

    render(<InstrumentAllocationPanel ticker="GSK.L" />);

    expect(await screen.findByTestId("instrument-allocation-source")).toHaveTextContent("A single company");
    expect(screen.getByRole("table", { name: "Countries" })).toHaveTextContent("United Kingdom100.0%");
    expect(screen.queryByText(/top holdings shown make up/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Refresh" })).not.toBeInTheDocument();
  });

  it("labels hand-entered data and links its source document", async () => {
    mockGetAllocation.mockResolvedValueOnce(
      allocation({
        source: "manual",
        source_url: "https://example.com/factsheet.pdf",
        note: "Derived from valuations.",
      }),
    );

    render(<InstrumentAllocationPanel ticker="SERE.L" />);

    const link = await screen.findByRole("link", { name: "Manual (fund reports)" });
    expect(link).toHaveAttribute("href", "https://example.com/factsheet.pdf");
    expect(screen.getByTestId("instrument-allocation-note")).toHaveTextContent("Derived from valuations.");
  });

  it("refreshes a fund and shows the new data", async () => {
    mockGetAllocation.mockResolvedValueOnce(allocation({ kind: "fund_uncovered", source: null, top_holdings: [] }));
    mockRefresh.mockResolvedValueOnce({ updated: true, allocation: allocation() });

    render(<InstrumentAllocationPanel ticker="MINV.L" />);
    fireEvent.click(await screen.findByRole("button", { name: "Refresh" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Updated from Morningstar.");
    expect(mockRefresh).toHaveBeenCalledWith("MINV.L");
    expect(screen.getByRole("table", { name: "Top holdings" })).toHaveTextContent("Microsoft Corp");
  });

  it("says when no source covers the fund", async () => {
    const uncovered = allocation({ kind: "fund_uncovered", source: null, top_holdings: [] });
    mockGetAllocation.mockResolvedValueOnce(uncovered);
    mockRefresh.mockResolvedValueOnce({ updated: false, allocation: uncovered });

    render(<InstrumentAllocationPanel ticker="HICL.L" />);
    fireEvent.click(await screen.findByRole("button", { name: "Refresh" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Neither Morningstar nor justETF");
  });

  it("keeps the current data when a refresh fails", async () => {
    mockGetAllocation.mockResolvedValueOnce(allocation());
    mockRefresh.mockRejectedValueOnce(new Error("HTTP 502"));

    render(<InstrumentAllocationPanel ticker="MINV.L" />);
    fireEvent.click(await screen.findByRole("button", { name: "Refresh" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Refresh failed: HTTP 502");
    expect(screen.getByRole("table", { name: "Countries" })).toHaveTextContent("United States");
    expect(screen.getByRole("button", { name: "Refresh" })).not.toBeDisabled();
  });

  it("says when a fund has no look-through data", async () => {
    mockGetAllocation.mockResolvedValueOnce(
      allocation({ kind: "fund_uncovered", source: null, top_holdings: [] }),
    );

    render(<InstrumentAllocationPanel ticker="HICL.L" />);

    expect(await screen.findByTestId("instrument-allocation-source")).toHaveTextContent(
      "No look-through data for this fund yet",
    );
    expect(screen.queryByRole("table", { name: "Top holdings" })).not.toBeInTheDocument();
  });

  it("shows a load error", async () => {
    mockGetAllocation.mockRejectedValueOnce(new Error("allocation boom"));

    render(<InstrumentAllocationPanel ticker="MINV.L" />);

    expect(await screen.findByText("allocation boom")).toBeInTheDocument();
  });
});

describe("LookThroughCoverageNote (#9974)", () => {
  it("omits the not-covered warning when every fund is looked through", () => {
    render(
      <MemoryRouter>
        <LookThroughCoverageNote
          format={(v) => `£${v}`}
          totalValue={1000}
          coverage={{
            looked_through_value_gbp: 500,
            direct_value_gbp: 0,
            not_covered_value_gbp: 0,
            cash_value_gbp: 0,
            funds: [{ ticker: "VWRL.L", name: "All-World", value_gbp: 500, as_of: "2026-08-31" }],
            not_covered: [],
          }}
        />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("look-through-coverage")).toHaveTextContent("1 funds (£500) looked through");
    expect(screen.queryByTestId("look-through-not-covered")).not.toBeInTheDocument();
  });
});

describe("foldWeightRows (#9974)", () => {
  it("keeps short lists and folds a long tail into one row", () => {
    const short = [{ label: "A", weight_pct: 100 }];
    expect(foldWeightRows(short, () => "Other")).toBe(short);

    const long = Array.from({ length: 20 }, (_, i) => ({ label: `C${i}`, weight_pct: 5 }));
    const folded = foldWeightRows(long, (n) => `Other (${n} more)`);
    expect(folded).toHaveLength(15);
    expect(folded[14]).toEqual({ label: "Other (6 more)", weight_pct: 30 });
  });
});

describe("Look-through relative view (#10022)", () => {
  const coverage: LookThroughExposure["coverage"] = {
    looked_through_value_gbp: 600,
    direct_value_gbp: 0,
    not_covered_value_gbp: 250,
    cash_value_gbp: 150,
    funds: [{ ticker: "VWRL.L", name: "All-World", value_gbp: 600, as_of: "2026-08-31" }],
    not_covered: [{ ticker: "GBPG.L", name: "Gilts", value_gbp: 250 }],
  };
  const holdings: LookThroughHolding[] = [
    {
      key: "apple",
      name: "Apple",
      isin: "US0378331005",
      kind: "security",
      value_gbp: 400,
      weight_pct: 40,
      direct_value_gbp: 100,
      via_funds_value_gbp: 300,
      sources: [{ ticker: "VWRL.L", value_gbp: 300 }],
    },
  ];
  const renderLookThrough = (relative: boolean) =>
    render(
      <configContext.Provider value={configWith(relative)}>
        <MemoryRouter>
          <LookThroughCoverageNote coverage={coverage} format={(v) => `£${v}`} totalValue={1000} />
          <LookThroughHoldingsTable holdings={holdings} format={(v) => `£${v}`} totalValue={1000} />
        </MemoryRouter>
      </configContext.Provider>,
    );

  it("shows shares of the total instead of £ values", () => {
    renderLookThrough(true);

    expect(screen.getByTestId("look-through-coverage")).toHaveTextContent("1 funds (60.0%) looked through");
    expect(screen.getByTestId("look-through-not-covered")).toHaveTextContent("GBPG.L (25.0%)");
    const row = screen.getByRole("row", { name: /Apple/ });
    expect(row).toHaveTextContent("10.0%");
    expect(row).toHaveTextContent("30.0%");
    expect(document.body.textContent).not.toMatch(/£/);
  });

  it("shows £ values when relative view is off", () => {
    renderLookThrough(false);

    expect(screen.getByTestId("look-through-coverage")).toHaveTextContent("1 funds (£600) looked through");
    expect(screen.getByTestId("look-through-not-covered")).toHaveTextContent("GBPG.L (£250)");
    expect(screen.getByRole("row", { name: /Apple/ })).toHaveTextContent("£300");
  });
});

describe("LookThroughHoldingsTable other-in-funds breakdown (#11484)", () => {
  const other: LookThroughHolding = {
    key: "OTHER-IN-FUNDS",
    name: "Other holdings in funds",
    isin: null,
    kind: "other",
    value_gbp: 700,
    weight_pct: 70,
    direct_value_gbp: 0,
    via_funds_value_gbp: 700,
    sources: [
      { ticker: "IEFV.L", value_gbp: 500 },
      { ticker: "IGLT.L", value_gbp: 200 },
    ],
    other_breakdown: [
      { ticker: "IEFV.L", name: "iShares Value", value_gbp: 500, weight_pct: 50, listed_count: 10, holdings_count: 400, remaining_count: 390 },
      { ticker: "IGLT.L", name: "iShares Gilts", value_gbp: 200, weight_pct: 20, listed_count: 10, holdings_count: null, remaining_count: null },
      { ticker: "SEGA.L", name: "Euro govt", value_gbp: 1, weight_pct: 0.1, listed_count: 21, holdings_count: 536, remaining_count: null, grouped: true },
    ],
  };

  const renderTable = (relative = false) =>
    render(
      <configContext.Provider value={configWith(relative)}>
        <MemoryRouter>
          <LookThroughHoldingsTable holdings={[other]} format={(v) => `£${v}`} totalValue={1000} />
        </MemoryRouter>
      </configContext.Provider>,
    );

  it("is collapsed by default and expands into per-fund rows largest first", () => {
    renderTable();
    expect(screen.queryAllByTestId("look-through-other-part")).toHaveLength(0);

    const toggle = screen.getByRole("button", { name: "Show by fund (3 funds)" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);

    const parts = screen.getAllByTestId("look-through-other-part");
    // The parent row's fund list gives way to the per-fund rows.
    expect(screen.getAllByRole("link", { name: "IEFV.L" })).toHaveLength(1);
    expect(parts).toHaveLength(3);
    expect(parts[0]).toHaveTextContent("Rest of IEFV.L (390 more holdings)");
    expect(parts[2]).toHaveTextContent("Rest of SEGA.L (cash and unclassified)");
    expect(parts[0]).toHaveTextContent("£500");
    expect(parts[1]).toHaveTextContent("Rest of IGLT.L (beyond 10 listed holdings)");
    expect(within(parts[1]).getByRole("link", { name: "IGLT.L" })).toHaveAttribute("href", "/research/IGLT.L");

    fireEvent.click(screen.getByRole("button", { name: "Hide fund breakdown" }));
    expect(screen.queryAllByTestId("look-through-other-part")).toHaveLength(0);
  });

  it("shows per-fund shares, not £, under relative view", () => {
    renderTable(true);
    fireEvent.click(screen.getByRole("button", { name: /Show by fund/ }));

    expect(screen.getAllByTestId("look-through-other-part")[0]).toHaveTextContent("50.0%");
    expect(document.body.textContent).not.toMatch(/£/);
  });

  it("labels the row summing holdings past the table limit with its count", () => {
    const rest: LookThroughHolding = {
      ...other,
      key: "SMALLER-HOLDINGS",
      name: "Smaller holdings",
      kind: "rest",
      count: 412,
      other_breakdown: undefined,
    };
    render(
      <configContext.Provider value={configWith(false)}>
        <MemoryRouter>
          <LookThroughHoldingsTable holdings={[rest]} format={(v) => `£${v}`} totalValue={1000} />
        </MemoryRouter>
      </configContext.Provider>,
    );
    expect(screen.getByRole("row", { name: /Smaller holdings \(412 more\)/ })).toHaveTextContent("£700");
  });

  it("names SPDR holdings files as the source", () => {
    expect(lookThroughSourceName("spdr", "Manual")).toBe("State Street SPDR");
  });

  it("has no toggle when the row has no breakdown", () => {
    const { other_breakdown: _omit, ...plain } = other;
    render(
      <configContext.Provider value={configWith(false)}>
        <MemoryRouter>
          <LookThroughHoldingsTable holdings={[plain]} format={(v) => `£${v}`} totalValue={1000} />
        </MemoryRouter>
      </configContext.Provider>,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });
});

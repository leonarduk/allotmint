import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import i18n from "@/i18n";
import { PerformanceDashboard } from "@/components/PerformanceDashboard";
import {
  getPerformance,
  getAlphaVsBenchmark,
  getTrackingError,
  getMaxDrawdown,
  getGroupPerformance,
  getGroupAlphaVsBenchmark,
  getGroupTrackingError,
  getGroupMaxDrawdown,
  getFxAttribution,
} from "@/api";

vi.mock("@/api", () => ({
  getPerformance: vi.fn(),
  getAlphaVsBenchmark: vi.fn(),
  getTrackingError: vi.fn(),
  getMaxDrawdown: vi.fn(),
  getGroupPerformance: vi.fn(),
  getGroupAlphaVsBenchmark: vi.fn(),
  getGroupTrackingError: vi.fn(),
  getGroupMaxDrawdown: vi.fn(),
  getFxAttribution: vi.fn(),
}));

describe("PerformanceDashboard", () => {
  beforeEach(() => {
    i18n.changeLanguage("en");
    vi.mocked(getFxAttribution).mockResolvedValue({ owner: "jane", fx_attribution: null });
    vi.mocked(getAlphaVsBenchmark).mockResolvedValue({
      alpha_vs_benchmark: 0.01,
    });
    vi.mocked(getTrackingError).mockResolvedValue({
      tracking_error: 0.02,
    });
    vi.mocked(getMaxDrawdown).mockResolvedValue({
      max_drawdown: -0.35,
      peak: { date: "2024-02-01", value: 2100 },
      trough: { date: "2024-03-10", value: 1300, drawdown: -0.38 },
      series: [
        {
          date: "2024-02-01",
          portfolio_value: 2100,
          running_max: 2100,
          drawdown: 0,
        },
        {
          date: "2024-02-15",
          portfolio_value: 2000,
          running_max: 2100,
          drawdown: -0.0476,
        },
        {
          date: "2024-03-10",
          portfolio_value: 1300,
          running_max: 2100,
          drawdown: -0.381,
        },
      ],
    });
    vi.mocked(getPerformance).mockResolvedValue({
      history: [{ date: "2024-03-01", value: 1000 }],
      time_weighted_return: 0.04,
      xirr: 0.05,
      reportingDate: "2024-03-31",
      previousDate: "2024-02-29",
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("shows a skeleton, not a bare Loading line, while performance loads (#7215)", () => {
    vi.mocked(getPerformance).mockReturnValue(new Promise(() => {}));
    render(
      <MemoryRouter>
        <PerformanceDashboard owner="jane" />
      </MemoryRouter>,
    );

    const status = screen.getByRole("status", { name: "Loading…" });
    expect(status.querySelector(".animate-pulse")).not.toBeNull();
    expect(screen.queryByText("Loading…", { selector: "p" })).toBeNull();
  });

  it("renders reporting and previous date summary", async () => {
    render(
      <MemoryRouter>
        <PerformanceDashboard owner="jane" />
      </MemoryRouter>,
    );

    expect(
      await screen.findByTestId("reporting-date-summary"),
    ).toHaveTextContent("Reporting date: 2024-03-31");
    expect(screen.getByTestId("previous-date-summary")).toHaveTextContent(
      "Previous date: 2024-02-29",
    );
  });

  it("allows drilling into drawdown details on demand", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <PerformanceDashboard owner="jane" />
      </MemoryRouter>,
    );

    const toggle = await screen.findByRole("button", {
      name: /Explain this drop/i,
    });
    await user.click(toggle);

    expect(
      await screen.findByText(/Largest drop runs from/),
    ).toBeInTheDocument();
    const diagLinks = screen.getAllByRole("link", {
      name: /Open diagnostics/i,
    });
    expect(diagLinks[0]).toBeInTheDocument();
  });

  it("renders Open diagnostics as a secondary text link, not a primary button (#7214)", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/performance/jane"]}>
        <PerformanceDashboard owner="jane" />
      </MemoryRouter>,
    );

    await user.click(await screen.findByRole("button", { name: /Explain this drop/i }));
    const diagLinks = screen.getAllByRole("link", { name: /Open diagnostics/i });
    expect(diagLinks).toHaveLength(2);
    for (const link of diagLinks) {
      // An in-page anchor: it keeps the performance page and adds the hash (#12205).
      expect(link).toHaveAttribute("href", "/performance/jane#diagnostics");
      expect(link.style.backgroundColor).toBe("");
      expect(link.style.padding).toBe("");
    }
  });

  it("explains why time-weighted return and the cumulative chart differ (#7214)", async () => {
    render(
      <MemoryRouter>
        <PerformanceDashboard owner="jane" />
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("twr-vs-cumulative")).toHaveTextContent(
      /strips out the timing of deposits and withdrawals/,
    );
  });

  it("names the benchmark used for alpha and tracking error (#7230)", async () => {
    render(
      <MemoryRouter>
        <PerformanceDashboard owner="jane" />
      </MemoryRouter>,
    );

    expect(await screen.findAllByText("vs VWRL.L")).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: "What does Alpha vs Benchmark mean?" }),
    ).toBeInTheDocument();
  });

  it("renders metric labels in AA-contrast slate, not the old light greys (#7824)", async () => {
    render(
      <MemoryRouter>
        <PerformanceDashboard owner="jane" />
      </MemoryRouter>,
    );

    const subLabels = await screen.findAllByText("vs VWRL.L");
    const alphaLabel = screen
      .getByRole("button", { name: "What does Alpha vs Benchmark mean?" })
      .closest("div") as HTMLElement;
    for (const el of [alphaLabel, ...subLabels]) {
      expect(el).toHaveClass("text-[var(--surface-muted-color)]");
      expect(el.style.color).toBe("");
    }
    // Labels keep normal weight so values still read as the emphasis.
    expect(alphaLabel.style.fontWeight).toBe("");
  });

  it("auto-expands a plausible severe drawdown (-0.95) and shows the >90% warning", async () => {
    // mockResolvedValue (not Once): if the component ever re-fetched, a Once
    // override would fall back to the -0.35 default on the second call.
    vi.mocked(getMaxDrawdown).mockResolvedValue({
      max_drawdown: -0.95,
      peak: { date: "2024-02-01", value: 2100 },
      trough: { date: "2024-03-10", value: 100, drawdown: -0.952 },
      series: [
        {
          date: "2024-02-01",
          portfolio_value: 2100,
          running_max: 2100,
          drawdown: 0,
        },
        {
          date: "2024-03-10",
          portfolio_value: 100,
          running_max: 2100,
          drawdown: -0.952,
        },
      ],
    });

    render(
      <MemoryRouter>
        <PerformanceDashboard owner="jane" />
      </MemoryRouter>,
    );

    expect(
      await screen.findByTestId("drawdown-severe-warning"),
    ).toHaveTextContent(/Drops larger than 90%/i);
    // Details opened without a click, and the plausible value is quoted.
    expect(screen.getByText("Max drawdown details")).toBeInTheDocument();
    expect(screen.getByTestId("metric-max-drawdown")).toHaveTextContent("-95.00%");
    expect(
      screen.getByText(/The portfolio fell -95.00% from its peak/),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("drawdown-unreliable-warning"),
    ).not.toBeInTheDocument();
    expect(getMaxDrawdown).toHaveBeenCalledTimes(1);
  });

  // #8570: every metric is a fraction from the API. It is formatted directly
  // (no "|x| > 1 means percent" guessing) and implausible values show N/A.
  describe("metric units and plausibility (#8570)", () => {
    type Metrics = {
      alpha: number;
      trackingError: number;
      maxDrawdown: number;
      twr: number;
      xirr: number;
    };

    const renderWith = async (m: Metrics) => {
      // Persistent overrides (not mockResolvedValueOnce) so a re-fetch could
      // not silently fall back to the beforeEach defaults; the call-count
      // assertions below also prove the component fetched exactly once.
      vi.mocked(getAlphaVsBenchmark).mockResolvedValue({
        alpha_vs_benchmark: m.alpha,
      });
      vi.mocked(getTrackingError).mockResolvedValue({
        tracking_error: m.trackingError,
      });
      vi.mocked(getMaxDrawdown).mockResolvedValue({
        max_drawdown: m.maxDrawdown,
        peak: null,
        trough: null,
        series: [],
      });
      vi.mocked(getPerformance).mockResolvedValue({
        history: [{ date: "2024-03-01", value: 1000 }],
        time_weighted_return: m.twr,
        xirr: m.xirr,
        reportingDate: "2024-03-31",
        previousDate: "2024-02-29",
      });
      render(
        <MemoryRouter>
          <PerformanceDashboard owner="jane" />
        </MemoryRouter>,
      );
      await screen.findByTestId("reporting-date-summary");
      for (const fn of [
        getAlphaVsBenchmark,
        getTrackingError,
        getMaxDrawdown,
        getPerformance,
      ]) {
        expect(fn).toHaveBeenCalledTimes(1);
      }
    };

    const testIds = {
      alpha: "metric-alpha",
      trackingError: "metric-tracking-error",
      maxDrawdown: "metric-max-drawdown",
      twr: "metric-twr",
      xirr: "metric-xirr",
    } as const;

    it("formats normal fractions as percentages", async () => {
      await renderWith({
        alpha: 0.0123,
        trackingError: 0.045,
        maxDrawdown: -0.35,
        twr: 0.0596,
        xirr: 0.071,
      });
      expect(screen.getByTestId(testIds.alpha)).toHaveTextContent("1.23%");
      expect(screen.getByTestId(testIds.trackingError)).toHaveTextContent("4.50%");
      expect(screen.getByTestId(testIds.maxDrawdown)).toHaveTextContent("-35.00%");
      expect(screen.getByTestId(testIds.twr)).toHaveTextContent("5.96%");
      expect(screen.getByTestId(testIds.xirr)).toHaveTextContent("7.10%");
    });

    it("renders genuine values above 100% (1.5 -> 150.00%) instead of dividing by 100", async () => {
      await renderWith({
        alpha: 1.5,
        trackingError: 1.5,
        // Drawdown is bounded at -100%, so the full-loss edge is the
        // largest genuine magnitude it can take.
        maxDrawdown: -1,
        twr: 1.5,
        xirr: 1.5,
      });
      expect(screen.getByTestId(testIds.alpha)).toHaveTextContent("150.00%");
      expect(screen.getByTestId(testIds.trackingError)).toHaveTextContent("150.00%");
      expect(screen.getByTestId(testIds.maxDrawdown)).toHaveTextContent("-100.00%");
      expect(screen.getByTestId(testIds.twr)).toHaveTextContent("150.00%");
      expect(screen.getByTestId(testIds.xirr)).toHaveTextContent("150.00%");
    });

    it("renders implausible values (e.g. XIRR 14159.17) as N/A with an unreliable tooltip", async () => {
      await renderWith({
        alpha: 14159.17,
        trackingError: 2.5,
        maxDrawdown: -1.5,
        twr: -14159.17,
        xirr: 14159.17,
      });
      for (const id of Object.values(testIds)) {
        const el = screen.getByTestId(id);
        expect(el).toHaveTextContent(/^N\/A$/);
        expect(el).toHaveAttribute("data-unreliable", "true");
        expect(el).toHaveAttribute(
          "title",
          expect.stringMatching(/looks unreliable/),
        );
      }
      expect(screen.queryByText("141.59%")).not.toBeInTheDocument();
    });

    it("renders missing values as plain N/A without the unreliable tooltip", async () => {
      vi.mocked(getPerformance).mockResolvedValue({
        history: [{ date: "2024-03-01", value: 1000 }],
        time_weighted_return: null,
        xirr: null,
        reportingDate: "2024-03-31",
        previousDate: "2024-02-29",
      });
      render(
        <MemoryRouter>
          <PerformanceDashboard owner="jane" />
        </MemoryRouter>,
      );
      await screen.findByTestId("reporting-date-summary");
      const xirrEl = screen.getByTestId(testIds.xirr);
      expect(xirrEl).toHaveTextContent("N/A");
      expect(xirrEl).not.toHaveAttribute("data-unreliable");
    });

    // #9170: a missing XIRR says why it is missing instead of a bare N/A.
    it("explains a missing XIRR in its N/A tooltip", async () => {
      vi.mocked(getPerformance).mockResolvedValue({
        history: [{ date: "2024-03-01", value: 1000 }],
        time_weighted_return: 0.05,
        xirr: null,
        reportingDate: "2024-03-31",
        previousDate: "2024-02-29",
      });
      render(
        <MemoryRouter>
          <PerformanceDashboard owner="jane" />
        </MemoryRouter>,
      );
      await screen.findByTestId("reporting-date-summary");
      expect(screen.getByTestId(testIds.xirr)).toHaveAttribute(
        "title",
        expect.stringMatching(/needs dated cash flows/),
      );
      expect(screen.getByTestId(testIds.twr)).not.toHaveAttribute("title");
      // On screen too, not only in a hover tooltip (#7214).
      expect(screen.getByTestId("metric-xirr-reason")).toHaveTextContent(/needs dated cash flows/);
    });

    // #7214: the backend's reason picks the copy, so N/A says what is wrong.
    it.each([
      ["insufficient_cash_flows", /Not enough history/],
      ["no_solution", /No single yearly rate fits/],
    ])("shows the %s reason under a missing XIRR", async (reason, copy) => {
      vi.mocked(getPerformance).mockResolvedValue({
        history: [{ date: "2024-03-01", value: 1000 }],
        time_weighted_return: 0.05,
        xirr: null,
        xirrUnavailableReason: reason,
        reportingDate: "2024-03-31",
        previousDate: "2024-02-29",
      });
      render(
        <MemoryRouter>
          <PerformanceDashboard owner="jane" />
        </MemoryRouter>,
      );
      await screen.findByTestId("reporting-date-summary");
      expect(screen.getByTestId("metric-xirr-reason")).toHaveTextContent(copy);
      expect(screen.getByTestId(testIds.xirr)).toHaveAttribute("title", expect.stringMatching(copy));
    });

    it("says XIRR failed to load when the performance request failed", async () => {
      vi.mocked(getPerformance).mockRejectedValue(new Error("HTTP 500"));
      vi.spyOn(console, "error").mockImplementation(() => {});
      render(
        <MemoryRouter>
          <PerformanceDashboard owner="jane" />
        </MemoryRouter>,
      );
      expect(await screen.findByTestId("metric-xirr-reason")).toHaveTextContent(
        /couldn't be loaded/,
      );
    });

    it("shows no XIRR reason when XIRR has a value", async () => {
      render(
        <MemoryRouter>
          <PerformanceDashboard owner="jane" />
        </MemoryRouter>,
      );
      await screen.findByTestId("reporting-date-summary");
      expect(screen.queryByTestId("metric-xirr-reason")).toBeNull();
    });
  });

  // #7214: every metric on the page, the cumulative-return chart included,
  // has a one-click route to its glossary entry.
  it("links every metric and the cumulative return chart to /metrics-explained", async () => {
    vi.mocked(getAlphaVsBenchmark).mockResolvedValue({
      alpha_vs_benchmark: 0.01,
      series: [
        {
          date: "2024-03-01",
          portfolio_cumulative_return: 0,
          benchmark_cumulative_return: 0,
          excess_cumulative_return: 0,
        },
      ],
    });
    const { container } = render(
      <MemoryRouter>
        <PerformanceDashboard owner="jane" />
      </MemoryRouter>,
    );
    await screen.findByTestId("reporting-date-summary");
    const hrefs = Array.from(container.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    for (const anchor of [
      "alpha-vs-benchmark",
      "tracking-error",
      "max-drawdown",
      "time-weighted-return",
      "xirr",
      "cumulative-return",
    ]) {
      expect(hrefs).toContain(`/metrics-explained?days=365#${anchor}`);
    }
  });

  // #11616: the range is chosen on the page and passed in, so the glossary
  // links have to carry it — otherwise the overlay explains a different window
  // from the one on screen.
  it("carries the selected range into its glossary links (#11616)", async () => {
    const dashboard = (days?: number) => (
      <MemoryRouter>
        <PerformanceDashboard owner="jane" days={days} />
      </MemoryRouter>
    );
    const { container, rerender } = render(dashboard());
    await screen.findByTestId("reporting-date-summary");

    const glossaryHrefs = () =>
      Array.from(container.querySelectorAll("a"))
        .map((a) => a.getAttribute("href") ?? "")
        .filter((href) => href.startsWith("/metrics-explained"));

    expect(glossaryHrefs()).toContain(
      "/metrics-explained?days=365#alpha-vs-benchmark",
    );

    rerender(dashboard(30));
    await waitFor(() =>
      expect(glossaryHrefs()).toContain(
        "/metrics-explained?days=30#alpha-vs-benchmark",
      ),
    );

    // "Max" is sent to the API as a 100-year window, so the link says the same.
    rerender(dashboard(0));
    await waitFor(() =>
      expect(glossaryHrefs()).toContain(
        "/metrics-explained?days=36500#max-drawdown",
      ),
    );
  });

  describe("drawdown and non-finite edge cases (#8570 review)", () => {
    const mockMetrics = (overrides: {
      maxDrawdown?: number;
      alpha?: number;
      trackingError?: number;
      twr?: number;
      xirr?: number;
    }) => {
      vi.mocked(getAlphaVsBenchmark).mockResolvedValue({
        alpha_vs_benchmark: overrides.alpha ?? 0.01,
      });
      vi.mocked(getTrackingError).mockResolvedValue({
        tracking_error: overrides.trackingError ?? 0.02,
      });
      vi.mocked(getMaxDrawdown).mockResolvedValue({
        max_drawdown: overrides.maxDrawdown ?? -0.35,
        peak: { date: "2024-02-01", value: 2100 },
        trough: { date: "2024-03-10", value: 1300, drawdown: -0.38 },
        series: [
          { date: "2024-02-01", portfolio_value: 2100, running_max: 2100, drawdown: 0 },
          { date: "2024-03-10", portfolio_value: 1300, running_max: 2100, drawdown: -0.381 },
        ],
      });
      vi.mocked(getPerformance).mockResolvedValue({
        history: [{ date: "2024-03-01", value: 1000 }],
        time_weighted_return: overrides.twr ?? 0.04,
        xirr: overrides.xirr ?? 0.05,
        reportingDate: "2024-03-31",
        previousDate: "2024-02-29",
      });
    };

    const renderDashboard = async () => {
      render(
        <MemoryRouter>
          <PerformanceDashboard owner="jane" />
        </MemoryRouter>,
      );
      await screen.findByTestId("reporting-date-summary");
      expect(getMaxDrawdown).toHaveBeenCalledTimes(1);
      expect(getPerformance).toHaveBeenCalledTimes(1);
    };

    it.each([
      ["positive drawdown", 0.05],
      ["drawdown beyond -100%", -1.5],
    ])(
      "%s (%s): tile, details and warning all treat it as unreliable",
      async (_label, value) => {
        mockMetrics({ maxDrawdown: value });
        await renderDashboard();

        const tile = screen.getByTestId("metric-max-drawdown");
        expect(tile).toHaveTextContent(/^N\/A$/);
        expect(tile).toHaveAttribute("data-unreliable", "true");

        // Auto-expanded, with the unreliable warning -- not the ">90% drop"
        // copy, and no quoted percentage anywhere in the details.
        expect(screen.getByText("Max drawdown details")).toBeInTheDocument();
        expect(
          screen.getByTestId("drawdown-unreliable-warning"),
        ).toHaveTextContent(/impossible value/);
        expect(
          screen.queryByTestId("drawdown-severe-warning"),
        ).not.toBeInTheDocument();
        expect(screen.queryByText(/The portfolio fell/)).not.toBeInTheDocument();
      },
    );

    it("does not auto-expand or warn for an ordinary drawdown", async () => {
      mockMetrics({ maxDrawdown: -0.35 });
      await renderDashboard();
      expect(screen.getByTestId("metric-max-drawdown")).toHaveTextContent("-35.00%");
      expect(screen.queryByText("Max drawdown details")).not.toBeInTheDocument();
      expect(screen.queryByTestId("drawdown-severe-warning")).not.toBeInTheDocument();
      expect(screen.queryByTestId("drawdown-unreliable-warning")).not.toBeInTheDocument();
    });

    it.each([
      ["NaN", Number.NaN],
      ["Infinity", Number.POSITIVE_INFINITY],
      ["-Infinity", Number.NEGATIVE_INFINITY],
    ])("renders %s as the missing (plain N/A) state for every metric", async (_label, value) => {
      mockMetrics({
        alpha: value,
        trackingError: value,
        maxDrawdown: value,
        twr: value,
        xirr: value,
      });
      await renderDashboard();
      for (const id of [
        "metric-alpha",
        "metric-tracking-error",
        "metric-max-drawdown",
        "metric-twr",
        "metric-xirr",
      ]) {
        const el = screen.getByTestId(id);
        expect(el).toHaveTextContent(/^N\/A$/);
        expect(el).not.toHaveAttribute("data-unreliable");
      }
      expect(screen.queryByText(/NaN|Infinity|∞/)).not.toBeInTheDocument();
      // A non-finite drawdown is "missing", so nothing auto-expands.
      expect(screen.queryByText("Max drawdown details")).not.toBeInTheDocument();
    });
  });

  describe("benchmark on the Cumulative Return chart (#7833)", () => {
    it("plots the benchmark over the alpha series' date range when it is available", async () => {
      vi.mocked(getAlphaVsBenchmark).mockResolvedValue({
        alpha_vs_benchmark: 0.01,
        benchmark: "VWRL.L",
        series: [
          {
            date: "2024-03-01",
            portfolio_cumulative_return: 0,
            benchmark_cumulative_return: 0,
            excess_cumulative_return: 0,
          },
          {
            date: "2024-03-28",
            portfolio_cumulative_return: 0.05,
            benchmark_cumulative_return: 0.04,
            excess_cumulative_return: 0.01,
          },
        ],
      });
      render(
        <MemoryRouter>
          <PerformanceDashboard owner="jane" />
        </MemoryRouter>,
      );

      const basis = await screen.findByTestId("cumulative-return-basis");
      expect(basis).toHaveTextContent("2024-03-01 to 2024-03-28");
      expect(basis).toHaveTextContent("Alpha vs VWRL.L");
      expect(screen.queryByTestId("benchmark-series-unavailable")).toBeNull();
    });

    it("says the benchmark has no overlapping prices when the alpha series is empty", async () => {
      render(
        <MemoryRouter>
          <PerformanceDashboard owner="jane" />
        </MemoryRouter>,
      );

      expect(
        await screen.findByTestId("benchmark-series-unavailable"),
      ).toHaveTextContent("No VWRL.L prices overlap this period");
      expect(screen.queryByTestId("cumulative-return-basis")).toBeNull();
    });

    it("says the benchmark could not be loaded when the alpha request fails", async () => {
      vi.mocked(getAlphaVsBenchmark).mockRejectedValue(new Error("HTTP 500"));
      render(
        <MemoryRouter>
          <PerformanceDashboard owner="jane" />
        </MemoryRouter>,
      );

      expect(
        await screen.findByTestId("benchmark-series-unavailable"),
      ).toHaveTextContent("Couldn't load VWRL.L for comparison");
    });
  });

  describe("return basis under Alpha (#10339)", () => {
    const renderWithAlpha = (extra: Record<string, unknown>) => {
      vi.mocked(getAlphaVsBenchmark).mockResolvedValue({
        alpha_vs_benchmark: 0.01,
        benchmark: "VWRL.L",
        ...extra,
      });
      render(
        <MemoryRouter>
          <PerformanceDashboard owner="jane" />
        </MemoryRouter>,
      );
    };

    it("labels a total-return basis without the price share or a warning colour", async () => {
      renderWithAlpha({
        portfolio_return_basis: "total",
        portfolio_price_basis_share: 0,
        portfolio_unpriced_holdings: [],
      });

      const basis = await screen.findByTestId("alpha-return-basis");
      expect(basis).toHaveTextContent("Return basis: total return (dividends reinvested)");
      expect(basis).toHaveAttribute("data-basis", "total");
      expect(basis.style.color).toBe("");
      expect(screen.queryByTestId("alpha-price-basis-share")).toBeNull();
      // An empty unpriced list renders nothing, not an empty heading.
      expect(screen.queryByTestId("alpha-unpriced-holdings")).toBeNull();
    });

    it("labels a price basis with its share of value", async () => {
      renderWithAlpha({
        portfolio_return_basis: "price",
        portfolio_price_basis_share: 1,
        portfolio_unpriced_holdings: [],
      });

      expect(await screen.findByTestId("alpha-return-basis")).toHaveTextContent(
        "Return basis: price only (dividends not included)",
      );
      expect(screen.getByTestId("alpha-price-basis-share")).toHaveTextContent(
        "100% of value on price only",
      );
    });

    it("flags a mixed basis and lists the holdings left out with their basis", async () => {
      renderWithAlpha({
        portfolio_return_basis: "mixed",
        portfolio_price_basis_share: 0.25,
        portfolio_unpriced_holdings: [
          { ticker: "ABC.L", return_basis: "price" },
          { ticker: "XYZ.N", return_basis: "total" },
        ],
      });

      const basis = await screen.findByTestId("alpha-return-basis");
      expect(basis).toHaveTextContent("Return basis: mixed: some holdings are price only");
      expect(basis).toHaveAttribute("data-basis", "mixed");
      expect(basis.style.color).not.toBe("");
      expect(screen.getByTestId("alpha-price-basis-share")).toHaveTextContent(
        "25% of value on price only",
      );
      expect(screen.getByTestId("alpha-unpriced-holdings")).toHaveTextContent(
        "Left out for want of prices: ABC.L (price only), XYZ.N (total return)",
      );
    });

    it("omits the price share when nothing was priced", async () => {
      renderWithAlpha({
        portfolio_return_basis: "price",
        portfolio_price_basis_share: null,
        portfolio_unpriced_holdings: [{ ticker: "ABC.L", return_basis: "price" }],
      });

      expect(await screen.findByTestId("alpha-return-basis")).toBeInTheDocument();
      expect(screen.queryByTestId("alpha-price-basis-share")).toBeNull();
      expect(screen.getByTestId("alpha-unpriced-holdings")).toHaveTextContent("ABC.L (price only)");
    });

    it("renders nothing extra for a response without the basis fields", async () => {
      renderWithAlpha({});

      expect(await screen.findByTestId("metric-alpha")).toBeInTheDocument();
      expect(screen.queryByTestId("alpha-return-basis")).toBeNull();
      expect(screen.queryByTestId("alpha-price-basis-share")).toBeNull();
      expect(screen.queryByTestId("alpha-unpriced-holdings")).toBeNull();
    });
  });

  describe("group scope (#7228)", () => {
    beforeEach(() => {
      vi.mocked(getGroupAlphaVsBenchmark).mockResolvedValue({
        alpha_vs_benchmark: 0.03,
      });
      vi.mocked(getGroupTrackingError).mockResolvedValue({
        tracking_error: 0.04,
      });
      vi.mocked(getGroupMaxDrawdown).mockResolvedValue({
        max_drawdown: -0.2,
        peak: null,
        trough: null,
        series: [],
      });
      vi.mocked(getGroupPerformance).mockResolvedValue({
        history: [{ date: "2024-03-01", value: 5000 }],
        time_weighted_return: 0.06,
        xirr: 0.07,
        reportingDate: "2024-03-31",
        previousDate: "2024-02-29",
      });
    });

    it("fetches the combined group series instead of an owner's when group is set", async () => {
      render(
        <MemoryRouter>
          <PerformanceDashboard owner={null} group="all" />
        </MemoryRouter>,
      );

      expect(
        await screen.findByTestId("reporting-date-summary"),
      ).toHaveTextContent("Reporting date: 2024-03-31");

      expect(getGroupPerformance).toHaveBeenCalledWith("all", 365, false, undefined);
      expect(getGroupAlphaVsBenchmark).toHaveBeenCalledWith("all", "VWRL.L", 365, undefined);
      expect(getGroupTrackingError).toHaveBeenCalledWith("all", "VWRL.L", 365, undefined);
      expect(getGroupMaxDrawdown).toHaveBeenCalledWith("all", 365, undefined);
      expect(getPerformance).not.toHaveBeenCalled();
      expect(getAlphaVsBenchmark).not.toHaveBeenCalled();

      // Group endpoints return fractions too (#8570 unit audit).
      expect(screen.getByTestId("metric-alpha")).toHaveTextContent("3.00%");
      expect(screen.getByTestId("metric-tracking-error")).toHaveTextContent("4.00%");
      expect(screen.getByTestId("metric-max-drawdown")).toHaveTextContent("-20.00%");
      expect(screen.getByTestId("metric-twr")).toHaveTextContent("6.00%");
      expect(screen.getByTestId("metric-xirr")).toHaveTextContent("7.00%");
    });

    // #7214: every household metric is priced on the same date as the history.
    it("passes asOf to every group metric request", async () => {
      render(
        <MemoryRouter>
          <PerformanceDashboard owner={null} group="all" asOf="2024-03-28" />
        </MemoryRouter>,
      );

      await screen.findByTestId("reporting-date-summary");
      const opts = { asOf: "2024-03-28" };
      expect(getGroupPerformance).toHaveBeenCalledWith("all", 365, false, opts);
      expect(getGroupAlphaVsBenchmark).toHaveBeenCalledWith("all", "VWRL.L", 365, opts);
      expect(getGroupTrackingError).toHaveBeenCalledWith("all", "VWRL.L", 365, opts);
      expect(getGroupMaxDrawdown).toHaveBeenCalledWith("all", 365, opts);
    });

    it("hides the owner-only diagnostics link in group scope", async () => {
      render(
        <MemoryRouter>
          <PerformanceDashboard owner={null} group="all" />
        </MemoryRouter>,
      );

      await screen.findByTestId("reporting-date-summary");
      expect(
        screen.queryByRole("link", { name: /Open diagnostics/i }),
      ).not.toBeInTheDocument();
    });

    it("prefers group scope over a stale owner value", async () => {
      render(
        <MemoryRouter>
          <PerformanceDashboard owner="jane" group="all" />
        </MemoryRouter>,
      );

      await screen.findByTestId("reporting-date-summary");
      expect(getGroupPerformance).toHaveBeenCalledWith("all", 365, false, undefined);
      expect(getPerformance).not.toHaveBeenCalled();
    });

    it("warns when TWR/XIRR are partial because a member's ledger is missing (#7228)", async () => {
      vi.mocked(getGroupPerformance).mockResolvedValueOnce({
        history: [{ date: "2024-03-01", value: 5000 }],
        time_weighted_return: 0.06,
        xirr: 0.07,
        reportingDate: "2024-03-31",
        previousDate: "2024-02-29",
        partial: true,
        missingMembers: ["joe"],
      });

      render(
        <MemoryRouter>
          <PerformanceDashboard owner={null} group="all" />
        </MemoryRouter>,
      );

      const warning = await screen.findByTestId("performance-partial-warning");
      expect(warning).toHaveTextContent("joe");
      // Members without a ledger are left out of the pooled figure, so the
      // copy must not claim it reads high (#10233).
      expect(warning).toHaveTextContent(/don't fully cover the household/);
      expect(warning).not.toHaveTextContent(/higher/i);
    });

    it("shows no partial warning when group data is complete", async () => {
      render(
        <MemoryRouter>
          <PerformanceDashboard owner={null} group="all" />
        </MemoryRouter>,
      );

      await screen.findByTestId("reporting-date-summary");
      expect(
        screen.queryByTestId("performance-partial-warning"),
      ).not.toBeInTheDocument();
    });

    it("computes group alpha and tracking error against the benchmark when both endpoints succeed", async () => {
      render(
        <MemoryRouter>
          <PerformanceDashboard owner={null} group="all" />
        </MemoryRouter>,
      );

      await screen.findByTestId("reporting-date-summary");
      expect(screen.getByText("Alpha vs Benchmark")).toBeInTheDocument();
      expect(screen.getByText("3.00%")).toBeInTheDocument();
      expect(screen.getByText("Tracking Error")).toBeInTheDocument();
      expect(screen.getByText("4.00%")).toBeInTheDocument();
      expect(
        screen.queryByTestId("performance-metrics-unavailable-warning"),
      ).not.toBeInTheDocument();
    });

    // Group alpha/tracking error are valid group-scope figures (the backend
    // derives them from the combined group series -- see the docstrings on
    // getGroupAlphaVsBenchmark / getGroupTrackingError in api.ts and the
    // backend test tests/common/test_group_alpha_combined_series.py). This
    // test only pins that the dashboard renders the API's values rather than
    // nulling them for group scope; it does not verify aggregation semantics.
    it("renders the group alpha and tracking error values returned by the API, not N/A", async () => {
      render(
        <MemoryRouter>
          <PerformanceDashboard owner={null} group="all" />
        </MemoryRouter>,
      );

      await screen.findByTestId("reporting-date-summary");
      expect(screen.getByTestId("metric-alpha")).toHaveTextContent("3.00%");
      expect(screen.getByTestId("metric-tracking-error")).toHaveTextContent(
        "4.00%",
      );
      expect(screen.getByTestId("metric-alpha")).not.toHaveTextContent("N/A");
      expect(screen.getByTestId("metric-tracking-error")).not.toHaveTextContent(
        "N/A",
      );
    });

    // DeepSeek review round 2 (#7228): a single failing group metric
    // endpoint used to blank the entire dashboard via Promise.all. These
    // cases confirm each metric degrades to "unavailable" independently
    // instead, and that the rest of the page still renders.
    it("renders group alpha as unavailable, without blanking the dashboard, when its endpoint fails", async () => {
      vi.mocked(getGroupAlphaVsBenchmark).mockRejectedValueOnce(
        new Error("HTTP 404 - Not Found"),
      );

      render(
        <MemoryRouter>
          <PerformanceDashboard owner={null} group="all" />
        </MemoryRouter>,
      );

      expect(
        await screen.findByTestId("performance-metrics-unavailable-warning"),
      ).toHaveTextContent("Alpha vs Benchmark");
      // The chart data and other metrics still loaded successfully.
      expect(
        await screen.findByTestId("reporting-date-summary"),
      ).toHaveTextContent("Reporting date: 2024-03-31");
      expect(screen.getByText("Tracking Error")).toBeInTheDocument();
      expect(screen.getByText("4.00%")).toBeInTheDocument();
    });

    it("renders group tracking error as unavailable, without blanking the dashboard, when its endpoint fails", async () => {
      vi.mocked(getGroupTrackingError).mockRejectedValueOnce(
        new Error("HTTP 500 - Internal Server Error"),
      );

      render(
        <MemoryRouter>
          <PerformanceDashboard owner={null} group="all" />
        </MemoryRouter>,
      );

      expect(
        await screen.findByTestId("performance-metrics-unavailable-warning"),
      ).toHaveTextContent("Tracking Error");
      expect(
        await screen.findByTestId("reporting-date-summary"),
      ).toHaveTextContent("Reporting date: 2024-03-31");
      expect(screen.getByText("Alpha vs Benchmark")).toBeInTheDocument();
      expect(screen.getByText("3.00%")).toBeInTheDocument();
    });

    it("shows a chart-unavailable message, without losing alpha/tracking-error, when getGroupPerformance fails entirely", async () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.mocked(getGroupPerformance).mockRejectedValueOnce(
        new Error("HTTP 503 - Service Unavailable"),
      );

      render(
        <MemoryRouter>
          <PerformanceDashboard owner={null} group="all" />
        </MemoryRouter>,
      );

      expect(
        await screen.findByTestId("performance-chart-unavailable"),
      ).toBeInTheDocument();
      // #7629: the metrics that loaded must still render alongside it.
      expect(screen.getByTestId("metric-alpha")).toHaveTextContent("3.00%");
      expect(screen.getByTestId("metric-tracking-error")).toHaveTextContent("4.00%");
      expect(screen.getByTestId("metric-max-drawdown")).toHaveTextContent("-20.00%");
      expect(
        screen.getByTestId("performance-metrics-unavailable-warning"),
      ).toHaveTextContent("Portfolio Value");
      expect(consoleError).toHaveBeenCalledWith(
        "Performance metric failed to load",
        expect.any(Error),
      );
      consoleError.mockRestore();
    });

    it("renders the metrics and an empty-history message, not endless loading, when getGroupPerformance succeeds with no history (#7629)", async () => {
      const consoleError = vi.spyOn(console, "error");
      vi.mocked(getGroupPerformance).mockResolvedValueOnce({
        history: [],
        time_weighted_return: null,
        xirr: null,
        reportingDate: null,
        previousDate: null,
      });

      render(
        <MemoryRouter>
          <PerformanceDashboard owner={null} group="all" />
        </MemoryRouter>,
      );

      expect(
        await screen.findByTestId("performance-chart-empty"),
      ).toHaveTextContent("There is no portfolio value history for this period yet.");
      expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("performance-chart-unavailable"),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("metric-alpha")).toHaveTextContent("3.00%");
      expect(screen.getByTestId("metric-tracking-error")).toHaveTextContent("4.00%");
      // A successful (if empty) response is not a failure: no warning, no log.
      expect(
        screen.queryByTestId("performance-metrics-unavailable-warning"),
      ).not.toBeInTheDocument();
      expect(consoleError).not.toHaveBeenCalledWith(
        "Performance metric failed to load",
        expect.anything(),
      );
      consoleError.mockRestore();
    });
  });

  // #10755: on a cold backend cache the parallel metric requests can pass the
  // client timeout. The banner offers Retry, which refetches only the failed
  // metrics and keeps the ones that loaded (#10083).
  describe("retrying failed metrics (#10755)", () => {
    const timeout = (url: string) => new Error(`Request timed out after 30s: ${url}`);

    it("recovers every metric after a cold-cache timeout without a reload", async () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      const user = userEvent.setup();
      vi.mocked(getAlphaVsBenchmark).mockRejectedValueOnce(timeout("/alpha"));
      vi.mocked(getTrackingError).mockRejectedValueOnce(timeout("/tracking-error"));
      vi.mocked(getMaxDrawdown).mockRejectedValueOnce(timeout("/max-drawdown"));
      vi.mocked(getPerformance).mockRejectedValueOnce(timeout("/performance"));

      render(
        <MemoryRouter>
          <PerformanceDashboard owner="jane" />
        </MemoryRouter>,
      );

      const warning = await screen.findByTestId("performance-metrics-unavailable-warning");
      expect(warning).toHaveTextContent(
        "Alpha vs Benchmark, Tracking Error, Max Drawdown, Portfolio Value",
      );
      expect(screen.getByTestId("metric-twr")).toHaveTextContent("N/A");

      await user.click(screen.getByRole("button", { name: "Retry" }));

      expect(await screen.findByTestId("metric-twr")).toHaveTextContent("4.00%");
      await waitFor(() =>
        expect(
          screen.queryByTestId("performance-metrics-unavailable-warning"),
        ).not.toBeInTheDocument(),
      );
      expect(screen.getByTestId("metric-alpha")).toHaveTextContent("1.00%");
      expect(screen.getByTestId("metric-tracking-error")).toHaveTextContent("2.00%");
      expect(screen.getByTestId("metric-max-drawdown")).toHaveTextContent("-35.00%");
      expect(screen.getByTestId("metric-xirr")).toHaveTextContent("5.00%");
      expect(screen.queryByTestId("performance-chart-unavailable")).not.toBeInTheDocument();
      consoleError.mockRestore();
    });

    it("refetches only the failed metric and keeps the loaded ones on screen", async () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      const user = userEvent.setup();
      vi.mocked(getTrackingError).mockRejectedValueOnce(timeout("/tracking-error"));

      render(
        <MemoryRouter>
          <PerformanceDashboard owner="jane" />
        </MemoryRouter>,
      );

      expect(
        await screen.findByTestId("performance-metrics-unavailable-warning"),
      ).toHaveTextContent("Tracking Error");
      await user.click(screen.getByRole("button", { name: "Retry" }));

      await waitFor(() =>
        expect(screen.getByTestId("metric-tracking-error")).toHaveTextContent("2.00%"),
      );
      expect(getTrackingError).toHaveBeenCalledTimes(2);
      expect(getAlphaVsBenchmark).toHaveBeenCalledTimes(1);
      expect(getMaxDrawdown).toHaveBeenCalledTimes(1);
      expect(getPerformance).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("metric-alpha")).toHaveTextContent("1.00%");
      expect(
        screen.queryByTestId("performance-metrics-unavailable-warning"),
      ).not.toBeInTheDocument();
      consoleError.mockRestore();
    });

    it("keeps the banner, and the loaded metrics, when the retry fails again", async () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      const user = userEvent.setup();
      vi.mocked(getPerformance)
        .mockRejectedValueOnce(timeout("/performance"))
        .mockRejectedValueOnce(timeout("/performance"));

      render(
        <MemoryRouter>
          <PerformanceDashboard owner="jane" />
        </MemoryRouter>,
      );

      await screen.findByTestId("performance-chart-unavailable");
      await user.click(screen.getByRole("button", { name: "Retry" }));

      await waitFor(() => expect(getPerformance).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled(),
      );
      expect(
        screen.getByTestId("performance-metrics-unavailable-warning"),
      ).toHaveTextContent("Portfolio Value");
      expect(screen.getByTestId("performance-chart-unavailable")).toBeInTheDocument();
      expect(screen.getByTestId("metric-alpha")).toHaveTextContent("1.00%");
      expect(screen.getByTestId("metric-max-drawdown")).toHaveTextContent("-35.00%");
      consoleError.mockRestore();
    });

    it("drops a retry that settles after the range changed, and leaves Retry usable", async () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      const user = userEvent.setup();
      let resolveStaleRetry: (value: { tracking_error: number }) => void = () => {};
      vi.mocked(getTrackingError)
        .mockRejectedValueOnce(timeout("/tracking-error"))
        .mockReturnValueOnce(
          new Promise((resolve) => {
            resolveStaleRetry = resolve;
          }),
        );

      const dashboard = (days?: number) => (
        <MemoryRouter>
          <PerformanceDashboard owner="jane" days={days} />
        </MemoryRouter>
      );
      const { rerender } = render(dashboard());

      await user.click(await screen.findByRole("button", { name: "Retry" }));
      // Changing the range starts a fresh load for the new window while the
      // retry for the old one is still in flight.
      rerender(dashboard(30));
      await waitFor(() =>
        expect(screen.getByTestId("metric-tracking-error")).toHaveTextContent("2.00%"),
      );

      resolveStaleRetry({ tracking_error: 0.99 });
      await waitFor(() => expect(getTrackingError).toHaveBeenCalledTimes(3));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(screen.getByTestId("metric-tracking-error")).toHaveTextContent("2.00%");
      expect(
        screen.queryByTestId("performance-metrics-unavailable-warning"),
      ).not.toBeInTheDocument();
      consoleError.mockRestore();
    });

    it("disables Retry while the retry is in flight", async () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      const user = userEvent.setup();
      vi.mocked(getMaxDrawdown)
        .mockRejectedValueOnce(timeout("/max-drawdown"))
        .mockReturnValueOnce(new Promise(() => {}));

      render(
        <MemoryRouter>
          <PerformanceDashboard owner="jane" />
        </MemoryRouter>,
      );

      const retry = await screen.findByRole("button", { name: "Retry" });
      await user.click(retry);

      expect(screen.getByRole("button", { name: "Retry" })).toBeDisabled();
      consoleError.mockRestore();
    });
  });
});

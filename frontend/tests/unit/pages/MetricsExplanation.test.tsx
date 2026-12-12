import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { Link, MemoryRouter } from "react-router-dom";
import { axe } from "jest-axe";
import MetricsExplanation from "@/pages/MetricsExplanation";
import { TECHNICALS_GLOSSARY } from "@/lib/technicalsGlossary";
import { PLOT_GLOSSARY, PLOT_GUIDE_ANCHOR } from "@/lib/plotGlossary";

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/metrics-explained"]}>
      <MetricsExplanation />
    </MemoryRouter>,
  );
}

describe("MetricsExplanation", () => {
  it("filters entries as you type and restores everything when cleared", () => {
    const { container } = renderPage();
    const input = screen.getByLabelText("Filter glossary");
    const visible = (id: string) =>
      (container.querySelector(`#${id}`) as HTMLElement).style.display !== "none";

    fireEvent.change(input, { target: { value: "sharpe" } });
    expect(visible("sharpe-ratio")).toBe(true);
    expect(visible("rsi")).toBe(false);

    fireEvent.change(input, { target: { value: "zzzz-no-such-term" } });
    expect(screen.getByText("No glossary entries match.")).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "" } });
    expect(visible("rsi")).toBe(true);
    expect(visible("sharpe-ratio")).toBe(true);
    expect(visible("retirement-terms")).toBe(true);
  });

  it("keeps every entry in the DOM and filters by title for several terms", () => {
    const { container } = renderPage();
    const input = screen.getByLabelText("Filter glossary");
    const hidden = () =>
      Array.from(container.querySelectorAll<HTMLElement>("div[id]")).filter(
        (el) => el.style.display === "none",
      );
    expect(hidden()).toHaveLength(0);
    fireEvent.change(input, { target: { value: "beta" } });
    const afterBeta = hidden().length;
    expect(afterBeta).toBeGreaterThan(20);
    expect(container.querySelector("#beta")).not.toHaveStyle("display: none");
    fireEvent.change(input, { target: { value: "" } });
    expect(hidden()).toHaveLength(0);
  });

  it("clears an active filter and shows the entry when a hash link arrives", () => {
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    try {
      const { container } = render(
        <MemoryRouter initialEntries={["/metrics-explained#rsi"]}>
          <MetricsExplanation />
        </MemoryRouter>,
      );
      expect(container.querySelector("#rsi")).not.toHaveStyle("display: none");
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it("clears a filter that hides a newly navigated anchor and scrolls to it", async () => {
    const scrolled: string[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn(function (this: HTMLElement) {
      scrolled.push(this.id);
    });
    try {
      const { container } = render(
        <MemoryRouter initialEntries={["/metrics-explained"]}>
          <Link to="/metrics-explained#sharpe-ratio">go</Link>
          <MetricsExplanation />
        </MemoryRouter>,
      );
      fireEvent.change(screen.getByLabelText("Filter glossary"), {
        target: { value: "beta" },
      });
      expect(container.querySelector("#sharpe-ratio")).toHaveStyle(
        "display: none",
      );
      await act(async () => {
        fireEvent.click(screen.getByText("go"));
      });
      await waitFor(() =>
        expect(screen.getByLabelText("Filter glossary")).toHaveValue(""),
      );
      expect(container.querySelector("#sharpe-ratio")).not.toHaveStyle(
        "display: none",
      );
      expect(scrolled).toContain("sharpe-ratio");
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it("lists the sections in a contents nav", () => {
    renderPage();
    const nav = screen.getByRole("navigation", { name: "Glossary contents" });
    expect(nav.querySelectorAll("button").length).toBeGreaterThan(5);
  });

  it("has an entry for every technicals term the research page links to", () => {
    const { container } = renderPage();

    expect(container.querySelector("#technical-analysis")).not.toBeNull();
    for (const entry of TECHNICALS_GLOSSARY) {
      const node = container.querySelector(`#${entry.id}`);
      expect(node).not.toBeNull();
      expect(node?.textContent).toContain(entry.detail);
    }
    expect(screen.getByText("Golden cross and death cross")).toBeInTheDocument();
  });

  it("scrolls to the entry named in the URL fragment", () => {
    const scrolled: string[] = [];
    // jsdom does not implement scrollIntoView, so stub it for this test only.
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn(function (this: HTMLElement) {
      scrolled.push(this.id);
    });
    try {
      render(
        <MemoryRouter initialEntries={["/metrics-explained#golden-death-cross"]}>
          <MetricsExplanation />
        </MemoryRouter>,
      );
      expect(scrolled).toEqual(["golden-death-cross"]);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it("covers the jargon terms used elsewhere in the app with a stable anchor each", () => {
    const { container } = renderPage();

    const anchors = [
      "alpha-vs-benchmark",
      "tracking-error",
      "max-drawdown",
      "time-weighted-return",
      "xirr",
      "cumulative-return",
      "rsi",
      "moving-average",
      "sharpe-ratio",
      "screener-risk-return",
      "debt-equity",
      "volatility",
      "checks-skipped",
      "peg-ratio",
      "lt-debt-equity",
      "interest-coverage",
      "current-ratio",
      "quick-ratio",
      "free-cash-flow",
      "eps",
      "roa",
      "roe",
      "roi",
      "beta",
      "market-cap",
      "buy-sell-signal",
      "beds",
      "propagator",
      "water",
      "feed",
      "sunlight",
      "sown",
      "budding",
      "leafing",
      "fruiting",
    ];

    for (const anchor of anchors) {
      expect(container.querySelector(`#${anchor}`)).not.toBeNull();
    }
  });

  it("explains growth stages by holding period and condition by gain (#7200)", () => {
    renderPage();

    expect(screen.getByText(/held for under 30 days/i)).toBeInTheDocument();
    expect(
      screen.getByText(/never sends it back to Sown/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Wilting: down 20% or more/i)).toBeInTheDocument();
  });

  it("defines every Plot glossary term under the Plot guide anchor (#7210)", () => {
    const { container } = renderPage();

    const guide = container.querySelector(`#${PLOT_GUIDE_ANCHOR}`);
    expect(guide).not.toBeNull();
    for (const entry of PLOT_GLOSSARY) {
      const node = guide?.querySelector(`#${entry.id}`);
      expect(node, entry.id).not.toBeNull();
      expect(node?.textContent).toContain(entry.title);
    }
    // The coinages that only renamed a finance word are gone (#7210).
    expect(screen.queryByRole("heading", { name: "Propagator" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Holding period" })).toBeInTheDocument();
  });

  it("has no accessibility violations", async () => {
    const { container } = renderPage();
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

describe("MetricsExplanation without a portfolio context", () => {
  it("shows a hint instead of dashes for the live values", () => {
    const { container } = renderPage();
    for (const id of [
      "alpha-vs-benchmark",
      "tracking-error",
      "max-drawdown",
    ]) {
      const section = container.querySelector(`#${id}`);
      expect(section, id).not.toBeNull();
      expect(section?.textContent, id).toContain("Your own figures appear here");
      expect(section?.textContent, id).not.toMatch(/\s—\s|: —/);
    }
    expect(
      screen.getAllByText(/Your own figures appear here/).length,
    ).toBeGreaterThanOrEqual(3);
  });
});

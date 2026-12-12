import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PerformanceDiagnosticsPanel from "@/components/PerformanceDiagnosticsPanel";

const mockGetPerformance = vi.hoisted(() => vi.fn());
const mockGetPortfolioHoldings = vi.hoisted(() => vi.fn());

vi.mock("@/api", async () => {
  const actual = await vi.importActual<typeof import("@/api")>("@/api");
  return {
    ...actual,
    getPerformance: mockGetPerformance,
    getPortfolioHoldings: mockGetPortfolioHoldings,
  };
});

describe("PerformanceDiagnosticsPanel (#12205)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetPerformance.mockResolvedValue({
      history: [
        { date: "2026-01-01", drawdown: 0 },
        { date: "2026-01-02", drawdown: -0.05 },
        { date: "2026-01-03", drawdown: -0.15 },
        { date: "2026-01-04", drawdown: 0 },
      ],
      dataQualityIssues: [],
    });
    mockGetPortfolioHoldings.mockResolvedValue({ holdings: [] });
  });

  it("loads the owner's history and lists the drawdown events", async () => {
    render(<PerformanceDiagnosticsPanel owner="alex" />);

    expect(await screen.findByText("Drawdown events")).toBeInTheDocument();
    expect(mockGetPerformance).toHaveBeenCalledWith("alex");
    expect(screen.getByRole("button", { name: "Inspect holdings" })).toBeInTheDocument();
    // It is a section of a page, so it brings no page heading or menu of its own.
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  });

  it("shows holdings on the trough date when asked", async () => {
    render(<PerformanceDiagnosticsPanel owner="alex" />);

    fireEvent.click(await screen.findByRole("button", { name: "Inspect holdings" }));

    await waitFor(() =>
      expect(mockGetPortfolioHoldings).toHaveBeenCalledWith("alex", "2026-01-03"),
    );
    expect(await screen.findByText("Holdings on 2026-01-03")).toBeInTheDocument();
  });

  it("says so when the history cannot be loaded", async () => {
    mockGetPerformance.mockRejectedValue(new Error("boom"));

    render(<PerformanceDiagnosticsPanel owner="alex" />);

    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });
});

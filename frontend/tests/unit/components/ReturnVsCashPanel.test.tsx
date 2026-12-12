import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetReturnComparison = vi.hoisted(() => vi.fn());

vi.mock("@/api", () => ({ getReturnComparison: mockGetReturnComparison }));

import ReturnVsCashPanel from "@/components/ReturnVsCashPanel";

describe("ReturnVsCashPanel (#12205)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("renders CAGR, its basis and the cash rate for the owner", async () => {
    mockGetReturnComparison.mockResolvedValue({ owner: "alex", cagr: 0.081, cash_apy: 0.045 });

    render(<ReturnVsCashPanel owner="alex" days={365} />);

    const figure = await screen.findByText(/Portfolio CAGR: 8.10%/);
    expect(figure).toHaveTextContent(/Price only, on today's holdings/);
    expect(screen.getByText(/Recorded interest rate on today's cash: 4.50%/)).toBeInTheDocument();
    expect(mockGetReturnComparison).toHaveBeenCalledWith("alex", 365);
    expect(screen.getByRole("heading", { name: "Return Comparison – 1Y" })).toBeInTheDocument();
  });

  it("asks for at least a year, and ten years for max history", async () => {
    mockGetReturnComparison.mockResolvedValue({ owner: "alex", cagr: 0.05, cash_apy: null });

    const { rerender } = render(<ReturnVsCashPanel owner="alex" days={30} />);
    await screen.findByText(/Portfolio CAGR: 5.00%/);
    expect(mockGetReturnComparison).toHaveBeenLastCalledWith("alex", 365);
    expect(screen.getByRole("heading", { name: "Return Comparison – 1Y" })).toBeInTheDocument();

    rerender(<ReturnVsCashPanel owner="alex" days={0} />);
    await vi.waitFor(() =>
      expect(mockGetReturnComparison).toHaveBeenLastCalledWith("alex", 365 * 10),
    );
    expect(screen.getByRole("heading", { name: "Return Comparison – 10Y" })).toBeInTheDocument();
  });

  it("hides the cash line when no rate is available", async () => {
    mockGetReturnComparison.mockResolvedValue({ owner: "alex", cagr: 0.033, cash_apy: null });

    render(<ReturnVsCashPanel owner="alex" days={365} />);

    expect(await screen.findByText(/Portfolio CAGR: 3.30%/)).toBeInTheDocument();
    expect(screen.queryByText(/cash:/)).not.toBeInTheDocument();
  });

  it("clears the figures when the fetch fails", async () => {
    mockGetReturnComparison.mockRejectedValue(new Error("network error"));

    render(<ReturnVsCashPanel owner="alex" days={365} />);

    expect(await screen.findByText(/Portfolio CAGR: —/)).toBeInTheDocument();
  });
});

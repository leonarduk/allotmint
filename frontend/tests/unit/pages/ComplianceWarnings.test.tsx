import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockComplianceForOwner = vi.hoisted(() => vi.fn());

vi.mock("@/api", () => ({ complianceForOwner: mockComplianceForOwner }));

import ComplianceWarnings from "@/pages/ComplianceWarnings";
import type { ComplianceResult } from "@/types";

const result = (warnings: string[]): ComplianceResult => ({
  owner: "alice",
  warnings,
  trade_counts: { "2024-01": 1 },
  hold_countdowns: { AAA: 5 },
  trades_remaining: 4,
  trades_this_month: 1,
});

describe("Compliance summary on the Checks tab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockComplianceForOwner.mockResolvedValue(result([]));
  });

  it("renders hold countdowns and the monthly trade quota", async () => {
    render(<ComplianceWarnings owner="alice" tradeWarnings={new Set()} />);

    expect(await screen.findByText("AAA: 5 days remaining")).toBeInTheDocument();
    expect(screen.getByText(/4 remaining/)).toBeInTheDocument();
    expect(screen.getByText("No warnings.")).toBeInTheDocument();
  });

  it("does not repeat a warning shown against a trade (#12004)", async () => {
    mockComplianceForOwner.mockResolvedValue(
      result(["Sold AAA without approval", "Sold AAA without approval"]),
    );
    render(
      <ComplianceWarnings
        owner="alice"
        tradeWarnings={new Set(["Sold AAA without approval"])}
      />,
    );

    expect(
      await screen.findByText(/shown against the trade that triggered them/),
    ).toBeInTheDocument();
    expect(screen.queryByText("Sold AAA without approval")).not.toBeInTheDocument();
    expect(screen.queryByText("No warnings.")).not.toBeInTheDocument();
  });

  it("still lists a warning no checked trade carries", async () => {
    mockComplianceForOwner.mockResolvedValue(result(["Sold BBB without approval"]));
    render(<ComplianceWarnings owner="alice" tradeWarnings={new Set()} />);

    expect(await screen.findByText("Sold BBB without approval")).toBeInTheDocument();
    expect(
      screen.queryByText(/shown against the trade that triggered them/),
    ).not.toBeInTheDocument();
  });

  it("lists nothing while the trades are still loading", async () => {
    mockComplianceForOwner.mockResolvedValue(result(["Sold BBB without approval"]));
    render(<ComplianceWarnings owner="alice" tradeWarnings={null} />);

    await screen.findByText("AAA: 5 days remaining");
    expect(screen.queryByText("Sold BBB without approval")).not.toBeInTheDocument();
  });
});

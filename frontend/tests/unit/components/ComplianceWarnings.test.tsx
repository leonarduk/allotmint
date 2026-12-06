import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ComplianceWarnings, DISMISSED_STORAGE_KEY } from "@/components/ComplianceWarnings";

vi.mock("@/api", () => ({
  getCompliance: vi.fn(async (o: string) => ({
    owner: o,
    warnings: o === "alex" ? ["Sold XYZ without approval", "3 trades in 2025-04 (max 2)"] : [],
  })),
}));
vi.mock("@/ConfigContext", () => ({
  useConfig: () => ({ tabs: { "trade-compliance": true }, disabledTabs: [] }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, o?: { count?: number; owners?: number }) =>
      o?.count !== undefined ? `${k}:${o.count}/${o.owners}` : k,
  }),
}));

const owners = ["alex", "joe"];

describe("ComplianceWarnings", () => {
  beforeEach(() => window.localStorage.clear());

  it("collapses to a summary and expands with display names", async () => {
    render(<ComplianceWarnings owners={owners} ownerNames={{ alex: "Alex Smith" }} />);
    const toggle = await screen.findByRole("button", { name: /complianceWarnings.summary:2\/1/ });
    expect(screen.queryByText("Sold XYZ without approval")).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText("Alex Smith")).toBeTruthy();
    expect(screen.getByText("Sold XYZ without approval")).toBeTruthy();
    expect(screen.queryByText("alex")).toBeNull();
  });

  it("falls back to the owner id and keeps dismiss-by-signature", async () => {
    render(<ComplianceWarnings owners={owners} />);
    fireEvent.click(await screen.findByRole("button", { name: /summary/ }));
    expect(screen.getByText("alex")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "complianceWarnings.dismiss" }));
    await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
    expect(window.localStorage.getItem(DISMISSED_STORAGE_KEY)).toContain("alex");
  });
});

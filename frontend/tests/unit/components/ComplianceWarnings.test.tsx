import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ComplianceWarnings, DISMISSED_STORAGE_KEY } from "@/components/ComplianceWarnings";

const defaultCompliance = vi.hoisted(() => async (o: string) => ({
  owner: o,
  warnings: o === "alex" ? ["Sold XYZ without approval", "3 trades in 2025-04 (max 2)"] : [],
}));
vi.mock("@/api", () => ({ getCompliance: vi.fn(defaultCompliance) }));
const config = vi.hoisted(() => ({
  value: { tabs: { "trade-compliance": true } as Record<string, boolean>, disabledTabs: [] as string[] },
}));
vi.mock("@/ConfigContext", () => ({ useConfig: () => config.value }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, o?: { count?: number; owners?: number }) =>
      o?.count !== undefined ? `${k}:${o.count}/${o.owners}` : k,
  }),
}));

const owners = ["alex", "joe"];

describe("ComplianceWarnings", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    const { getCompliance } = await import("@/api");
    vi.mocked(getCompliance).mockImplementation(defaultCompliance as never);
    config.value = { tabs: { "trade-compliance": true }, disabledTabs: [] };
  });

  it("renders nothing and does not fetch when the tab is disabled", async () => {
    config.value = { tabs: { "trade-compliance": true }, disabledTabs: ["trade-compliance"] };
    const { getCompliance } = await import("@/api");
    vi.mocked(getCompliance).mockClear();
    const { container } = render(<ComplianceWarnings owners={owners} />);
    expect(container.innerHTML).toBe("");
    expect(getCompliance).not.toHaveBeenCalled();
  });

  it("drops owners whose fetch fails and lists only owners with warnings", async () => {
    const { getCompliance } = await import("@/api");
    vi.mocked(getCompliance).mockImplementation(async (o: string) => {
      if (o === "joe") throw new Error("402");
      return { owner: o, warnings: ["w1"] } as never;
    });
    render(<ComplianceWarnings owners={["alex", "joe", "lucy"]} />);
    fireEvent.click(await screen.findByRole("button", { name: /summary:2\/2/ }));
    expect(screen.queryByText("joe")).toBeNull();
  });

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

  it("shows the banner again when the warning set changes after a dismissal", async () => {
    const { getCompliance } = await import("@/api");
    const first = render(<ComplianceWarnings owners={["alex"]} />);
    fireEvent.click(await screen.findByRole("button", { name: "complianceWarnings.dismiss" }));
    await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
    first.unmount();

    const second = render(<ComplianceWarnings owners={["alex"]} />);
    await waitFor(() => expect(getCompliance).toHaveBeenCalled());
    expect(screen.queryByRole("region")).toBeNull();
    second.unmount();

    vi.mocked(getCompliance).mockImplementation(
      async (o: string) => ({ owner: o, warnings: ["A brand new warning"] }) as never,
    );
    render(<ComplianceWarnings owners={["lucy"]} />);
    expect(await screen.findByRole("region")).toBeTruthy();
  });

  it("renders nothing when no owner has warnings", async () => {
    const { getCompliance } = await import("@/api");
    const { container } = render(<ComplianceWarnings owners={["joe", "lucy"]} />);
    await waitFor(() => expect(getCompliance).toHaveBeenCalledWith("joe"));
    await waitFor(() => expect(getCompliance).toHaveBeenCalledWith("lucy"));
    expect(container.innerHTML).toBe("");
  });
});

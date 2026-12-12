import { describe, it, expect, vi, beforeEach } from "vitest";
import * as api from "../../src/api";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

vi.mock("../../src/api", () => ({
  getAlerts: vi.fn().mockResolvedValue([
    { ticker: "ABC", change_pct: 40, message: "ABC change 40% vs cost basis", timestamp: "2026-12-01T10:00:00Z" },
  ]),
}));
vi.mock("../../src/utils/errorToast", () => ({ default: vi.fn() }));

import Alerts from "../../src/pages/Alerts";

describe("Alerts", () => {
  beforeEach(() => window.localStorage.clear());

  it("shows date, instrument link, rule link and hides acknowledged alerts", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Alerts />
      </MemoryRouter>,
    );
    const link = await screen.findByRole("link", { name: "ABC" });
    expect(link).toHaveAttribute("href", "/research/ABC");
    expect(document.querySelector("time")).toHaveAttribute("datetime", "2026-12-01T10:00:00Z");
    expect(screen.getAllByRole("link", { name: /rule/i })[0]).toHaveAttribute("href", "/alert-settings");

    await user.click(screen.getByRole("button", { name: /acknowledge alert for ABC/i }));
    expect(screen.queryByRole("link", { name: "ABC" })).not.toBeInTheDocument();

    await user.click(screen.getByLabelText(/show acknowledged/i));
    expect(screen.getByRole("link", { name: "ABC" })).toBeInTheDocument();
  });

  it("keeps an alert acknowledged after remount and shows the all-acknowledged message", async () => {
    const user = userEvent.setup();
    const first = render(<MemoryRouter><Alerts /></MemoryRouter>);
    await user.click(await screen.findByRole("button", { name: /acknowledge alert for ABC/i }));
    first.unmount();

    render(<MemoryRouter><Alerts /></MemoryRouter>);
    expect(await screen.findByText("All alerts acknowledged.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "ABC" })).not.toBeInTheDocument();
  });

  it("renders an alert without a ticker with a plain label and no instrument link", async () => {
    vi.mocked(api.getAlerts).mockResolvedValueOnce([
      { ticker: "  ", change_pct: 1, message: "Something happened", timestamp: "2026-12-02T10:00:00Z" },
    ]);
    render(<MemoryRouter><Alerts /></MemoryRouter>);
    expect(await screen.findByText("Alert")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Alert" })).not.toBeInTheDocument();
  });

  it("keys acknowledgement on a server id when present, surviving a changed message", async () => {
    const user = userEvent.setup();
    const base = { ticker: "XYZ", change_pct: 5, timestamp: "2026-12-03T10:00:00Z", id: "a-1" };
    vi.mocked(api.getAlerts).mockResolvedValueOnce([{ ...base, message: "XYZ change 5%" }]);
    const first = render(<MemoryRouter><Alerts /></MemoryRouter>);
    await user.click(await screen.findByRole("button", { name: /acknowledge alert for XYZ/i }));
    first.unmount();

    vi.mocked(api.getAlerts).mockResolvedValueOnce([{ ...base, message: "XYZ change 6%" }]);
    render(<MemoryRouter><Alerts /></MemoryRouter>);
    expect(await screen.findByText("All alerts acknowledged.")).toBeInTheDocument();
  });
});

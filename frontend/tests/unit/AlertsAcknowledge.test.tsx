import { describe, it, expect, vi, beforeEach } from "vitest";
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
});

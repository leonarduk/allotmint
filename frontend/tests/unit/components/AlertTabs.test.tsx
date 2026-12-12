import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import AlertTabs from "@/components/AlertTabs";
import { configContext, type ConfigContextValue } from "@/ConfigContext";

function renderTabs(tab: "recent" | "settings", disabledTabs: string[] = []) {
  const config = { tabs: {}, disabledTabs } as unknown as ConfigContextValue;
  return render(
    <configContext.Provider value={config}>
      <MemoryRouter>
        <AlertTabs tab={tab} />
      </MemoryRouter>
    </configContext.Provider>,
  );
}

describe("AlertTabs (#12205)", () => {
  it("links Recent and Settings and marks the open one", () => {
    renderTabs("settings");

    expect(screen.getByRole("link", { name: "Recent" })).toHaveAttribute("href", "/alerts");
    const settings = screen.getByRole("link", { name: "Settings" });
    expect(settings).toHaveAttribute("href", "/alert-settings");
    expect(settings).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Recent" })).not.toHaveAttribute("aria-current");
  });

  it("shows nothing when the other tab is switched off", () => {
    renderTabs("recent", ["alertsettings"]);

    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  });
});

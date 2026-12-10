import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, vi } from "vitest";
import i18n from "@/i18n";
import Markets from "@/pages/Markets";
import { configContext, type ConfigContextValue } from "@/ConfigContext";

vi.mock("@/pages/MarketOverview", () => ({
  default: () => <div data-testid="market-overview" />,
}));
vi.mock("@/pages/TopMovers", () => ({
  default: () => <div data-testid="top-movers" />,
}));

const baseConfig: ConfigContextValue = {
  relativeViewEnabled: false,
  disabledTabs: [],
  tabs: { market: true, movers: true },
  theme: "system",
  reportingCurrency: "GBP",
  refreshConfig: async () => {},
  setRelativeViewEnabled: () => {},
} as unknown as ConfigContextValue;

function renderMarkets(tab: "overview" | "movers", config = baseConfig) {
  return render(
    <configContext.Provider value={config}>
      <MemoryRouter>
        <Markets tab={tab} />
      </MemoryRouter>
    </configContext.Provider>,
  );
}

describe("Markets page", () => {
  it("mounts only the market overview on /market", () => {
    renderMarkets("overview");
    expect(screen.getByTestId("market-overview")).toBeInTheDocument();
    expect(screen.queryByTestId("top-movers")).toBeNull();
    expect(screen.getByText(i18n.t("markets.explain.overview"))).toBeInTheDocument();
  });

  it("mounts only your movers on /movers", () => {
    renderMarkets("movers");
    expect(screen.getByTestId("top-movers")).toBeInTheDocument();
    expect(screen.queryByTestId("market-overview")).toBeNull();
    expect(screen.getByText(i18n.t("markets.explain.movers"))).toBeInTheDocument();
  });

  it("links each tab to its own URL and marks the active one", () => {
    renderMarkets("movers");
    const nav = screen.getByRole("navigation", { name: i18n.t("markets.tabsLabel") });
    const overview = screen.getByRole("link", { name: i18n.t("markets.tabs.overview") });
    const movers = screen.getByRole("link", { name: i18n.t("markets.tabs.movers") });
    expect(nav).toContainElement(overview);
    expect(overview).toHaveAttribute("href", "/market");
    expect(overview).not.toHaveAttribute("aria-current");
    expect(movers).toHaveAttribute("href", "/movers");
    expect(movers).toHaveAttribute("aria-current", "page");
  });

  it.each([
    ["overview", "movers"],
    ["movers", "market"],
  ] as const)("hides the tab bar on %s when %s is disabled", (tab, disabled) => {
    renderMarkets(tab, { ...baseConfig, disabledTabs: [disabled] });
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByText(i18n.t(`markets.explain.${tab}`))).toBeNull();
  });
});

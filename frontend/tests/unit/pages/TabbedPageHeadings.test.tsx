import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, vi } from "vitest";
import i18n from "@/i18n";
import AssetMix from "@/pages/AssetMix";
import Ideas from "@/pages/Ideas";
import Markets from "@/pages/Markets";
import { configContext, type ConfigContextValue } from "@/ConfigContext";
import { useRouteDocumentTitle } from "@/hooks/useRouteDocumentTitle";
import { tabbedPage } from "@/lib/tabbedPages";
import type { Mode } from "@/modes";

vi.mock("@/components/TransactionsPage", () => ({ TransactionsPage: () => null }));
vi.mock("@/pages/AllocationCharts", () => ({ default: () => null }));
vi.mock("@/pages/Strategy", () => ({ default: () => null }));
vi.mock("@/pages/MarketOverview", () => ({ default: () => null }));
vi.mock("@/pages/TopMovers", () => ({ default: () => null }));
vi.mock("@/pages/Trading", () => ({ default: () => null }));
vi.mock("@/pages/Screener", () => ({ Screener: () => null }));
vi.mock("@/pages/Watchlist", () => ({ default: () => null }));

const config = {
  disabledTabs: [],
  tabs: {},
} as unknown as ConfigContextValue;

// App sets the title from the route's mode; this stands in for it.
function Title({ mode }: { mode: Mode }) {
  useRouteDocumentTitle(mode);
  return null;
}

describe("tabbed page headings and titles (#12053)", () => {
  it.each([
    ["allocation", <AssetMix tab="current" />, "Asset Mix", "Current"],
    ["rebalance", <AssetMix tab="target" />, "Asset Mix", "Target"],
    ["transactions", <AssetMix tab="transactions" />, "Asset Mix", "Transactions"],
    ["market", <Markets tab="overview" />, "Markets", "Market overview"],
    ["movers", <Markets tab="movers" />, "Markets", "Your movers"],
    ["trading", <Ideas tab="signals" />, "Ideas", "Signals"],
    ["screener", <Ideas tab="screen" />, "Ideas", "Screen"],
    ["watchlist", <Ideas tab="watchlist" />, "Ideas", "Watchlist"],
  ] as const)("names the %s tab after its menu entry", (mode, page, menu, tab) => {
    render(
      <configContext.Provider value={config}>
        <MemoryRouter>
          <Title mode={mode} />
          {page}
        </MemoryRouter>
      </configContext.Provider>,
    );
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(menu);
    expect(document.title).toBe(`${menu} – ${tab} - AllotMint`);
  });

  it.each([
    ["performance", "", "Portfolio performance – Over time"],
    ["instrument", "", "Portfolio performance – Performance by sector"],
    ["taxtools", "", "Tax & Cash – Allowances"],
    ["taxtools", "?tab=harvest", "Tax & Cash – Tax Harvest"],
    ["cashdrag", "", "Tax & Cash – Cash Drag"],
    ["trade-compliance", "", "Trading Compliance – Checks"],
    ["settings", "", "Trading Compliance – Rules"],
  ] as const)("titles %s%s", (mode, search, expected) => {
    const page = tabbedPage(mode, search, config.tabs)!;
    expect(`${i18n.t(page.menuKey)} – ${i18n.t(page.tabKey)}`).toBe(expected);
  });

  it.each([
    ["screener", "trading", "Screener"],
    ["settings", "trade-compliance", "Trading Rules"],
    ["movers", "market", "Movers"],
    ["cashdrag", "taxtools", "Cash Drag"],
  ] as const)("names %s by its own menu entry when %s is off", (mode, host, name) => {
    const page = tabbedPage(mode, "", config.tabs, [host])!;
    expect(i18n.t(page.menuKey)).toBe(name);
  });

  it("is null for a page without tabs", () => {
    expect(tabbedPage("pension", "", config.tabs)).toBeNull();
  });
});

import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, it, expect, vi } from "vitest";
import i18n from "@/i18n";
import AssetMix, { type AssetMixTab } from "@/pages/AssetMix";
import { configContext, type ConfigContextValue } from "@/ConfigContext";

// A page module is only evaluated when its tab is rendered, so these counters
// show whether opening one tab pulls in the other.
const loaded = vi.hoisted(() => ({ current: 0, target: 0 }));
vi.mock("@/components/TransactionsPage", () => ({
  TransactionsPage: () => <div data-testid="transactions-list" />,
}));
vi.mock("@/pages/AllocationCharts", () => {
  loaded.current += 1;
  return { default: () => <div data-testid="current-mix" /> };
});
vi.mock("@/pages/Strategy", () => {
  loaded.target += 1;
  return { default: () => <div data-testid="target-mix" /> };
});

const baseConfig = {
  relativeViewEnabled: false,
  disabledTabs: [],
  tabs: { allocation: true, rebalance: true, transactions: true },
  theme: "system",
  reportingCurrency: "GBP",
  refreshConfig: async () => {},
  setRelativeViewEnabled: () => {},
} as unknown as ConfigContextValue;

function renderAssetMix(tab: AssetMixTab, entry: string, config = baseConfig) {
  return render(
    <configContext.Provider value={config}>
      <MemoryRouter initialEntries={[entry]}>
        <AssetMix tab={tab} />
      </MemoryRouter>
    </configContext.Provider>,
  );
}

const tabLink = (tab: AssetMixTab) =>
  screen.getByRole("link", { name: i18n.t(`assetMix.tabs.${tab}`) });

describe("Asset Mix page (#12005)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Runs first: module mocks are evaluated once per file.
  it("loads and mounts only the Current tab on /allocation", async () => {
    renderAssetMix("current", "/allocation");
    expect(await screen.findByTestId("current-mix")).toBeInTheDocument();
    expect(screen.queryByTestId("target-mix")).toBeNull();
    expect(loaded).toEqual({ current: 1, target: 0 });
    expect(screen.getByText(i18n.t("assetMix.explain.current"))).toBeInTheDocument();
  });

  it("mounts only the Target tab on /strategy", async () => {
    renderAssetMix("target", "/strategy");
    expect(await screen.findByTestId("target-mix")).toBeInTheDocument();
    expect(screen.queryByTestId("current-mix")).toBeNull();
    expect(screen.getByText(i18n.t("assetMix.explain.target"))).toBeInTheDocument();
    expect(tabLink("target")).toHaveAttribute("aria-current", "page");
    expect(tabLink("current")).not.toHaveAttribute("aria-current");
  });

  it("mounts only the Transactions tab on /transactions (#12032)", () => {
    renderAssetMix("transactions", "/transactions?owner=alex");
    expect(screen.getByTestId("transactions-list")).toBeInTheDocument();
    expect(screen.queryByTestId("current-mix")).toBeNull();
    expect(screen.queryByTestId("target-mix")).toBeNull();
    expect(screen.getByText(i18n.t("assetMix.explain.transactions"))).toBeInTheDocument();
    expect(tabLink("transactions")).toHaveAttribute("aria-current", "page");
    expect(tabLink("current")).toHaveAttribute("href", "/allocation?owner=alex");
  });

  it("keeps the query string, and so the selected owner, across tabs", () => {
    renderAssetMix("current", "/allocation?group=family&owner=alex&view=sector");
    expect(tabLink("current")).toHaveAttribute(
      "href",
      "/allocation?group=family&owner=alex&view=sector",
    );
    expect(tabLink("target")).toHaveAttribute(
      "href",
      "/strategy?group=family&owner=alex&view=sector",
    );
    expect(tabLink("transactions")).toHaveAttribute(
      "href",
      "/transactions?group=family&owner=alex&view=sector",
    );
  });

  it.each([
    ["current", "allocation", "rebalance"],
    ["target", "rebalance", "allocation"],
  ] as const)("hides the tab bar on %s when the other tab is disabled", (tab, own, other) => {
    renderAssetMix(tab, "/allocation", {
      ...baseConfig,
      tabs: { ...baseConfig.tabs, transactions: false, [own]: true, [other]: false },
    });
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByText(i18n.t(`assetMix.explain.${tab}`))).toBeNull();
  });
});

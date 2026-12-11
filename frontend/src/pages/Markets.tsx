import type { ComponentType } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import TabbedPageHeading from "../components/TabbedPageHeading";
import { useConfig } from "../ConfigContext";
import { isModeEnabled } from "../pageManifest";
import type { Mode } from "../modes";
import MarketOverview from "./MarketOverview";
import TopMovers from "./TopMovers";

export type MarketsTab = "overview" | "movers";

// One Markets page over two existing modes. Each tab keeps its own mode and URL
// (/market, /movers) so deep links and tab gating are unchanged; only the
// active tab is mounted, so neither fetches the other's data. The tabs stay
// separate on purpose: one is the whole market, the other the user's own
// holdings and watchlists.
const MARKETS_TABS: { id: MarketsTab; mode: Mode; path: string }[] = [
  { id: "overview", mode: "market", path: "/market" },
  { id: "movers", mode: "movers", path: "/movers" },
];

const TAB_CONTENT: Record<MarketsTab, ComponentType> = {
  overview: MarketOverview,
  movers: TopMovers,
};

export default function Markets({ tab }: { tab: MarketsTab }) {
  const { t } = useTranslation();
  const { tabs, disabledTabs } = useConfig();
  const TabContent = TAB_CONTENT[tab];
  const mode = MARKETS_TABS.find((item) => item.id === tab)!.mode;
  const visibleTabs = MARKETS_TABS.filter(
    (item) => item.id === tab || isModeEnabled(item.mode, tabs, disabledTabs),
  );

  return (
    <div>
      <div className="container mx-auto px-4 pt-4">
        <TabbedPageHeading mode={mode} />
      </div>
      {visibleTabs.length > 1 && (
        <div className="container mx-auto px-4">
          <nav
            aria-label={t("markets.tabsLabel")}
            className="mb-2 flex flex-wrap gap-2"
          >
            {visibleTabs.map((item) => (
              <Link
                key={item.id}
                to={item.path}
                aria-current={item.id === tab ? "page" : undefined}
                className={
                  item.id === tab
                    ? "rounded bg-blue-700 px-3 py-1 text-white!"
                    : "rounded bg-[var(--surface-muted-bg)] px-3 py-1 text-[var(--surface-card-color)]!"
                }
              >
                {t(`markets.tabs.${item.id}`)}
              </Link>
            ))}
          </nav>
          <p className="text-sm opacity-80">{t(`markets.explain.${tab}`)}</p>
        </div>
      )}
      <TabContent />
    </div>
  );
}

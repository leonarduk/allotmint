import { lazy, Suspense } from "react";
import { Link, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import ChartSkeleton from "../components/skeletons/ChartSkeleton";
import { useConfig } from "../ConfigContext";
import { isModeEnabled } from "../pageManifest";
import type { Mode } from "../modes";
import type { OwnerSummary } from "../types";

export type AssetMixTab = "current" | "target";

// One Asset Mix page over two existing modes (#12005). Each tab keeps its own
// mode and URL (/allocation, /strategy) so deep links and tab gating are
// unchanged; only the active tab is loaded and mounted, so neither fetches the
// other's data.
const ASSET_MIX_TABS: { id: AssetMixTab; mode: Mode; path: string }[] = [
  { id: "current", mode: "allocation", path: "/allocation" },
  { id: "target", mode: "rebalance", path: "/strategy" },
];

const AllocationCharts = lazy(() => import("./AllocationCharts"));
const Strategy = lazy(() => import("./Strategy"));

export default function AssetMix({
  tab,
  owners,
}: {
  tab: AssetMixTab;
  owners?: OwnerSummary[];
}) {
  const { t } = useTranslation();
  const { tabs, disabledTabs } = useConfig();
  const { search } = useLocation();
  const visibleTabs = ASSET_MIX_TABS.filter(
    (item) => item.id === tab || isModeEnabled(item.mode, tabs, disabledTabs),
  );

  return (
    <div>
      {visibleTabs.length > 1 && (
        <div className="container mx-auto px-4 pt-4">
          <nav aria-label={t("assetMix.tabsLabel")} className="mb-2 flex flex-wrap gap-2">
            {visibleTabs.map((item) => (
              <Link
                key={item.id}
                // The query string travels with the tab, so the owner in view stays selected.
                to={{ pathname: item.path, search }}
                aria-current={item.id === tab ? "page" : undefined}
                className={
                  item.id === tab
                    ? "rounded bg-blue-700 px-3 py-1 text-white!"
                    : "rounded bg-[var(--surface-muted-bg)] px-3 py-1 text-[var(--surface-card-color)]!"
                }
              >
                {t(`assetMix.tabs.${item.id}`)}
              </Link>
            ))}
          </nav>
          <p className="text-sm opacity-80">{t(`assetMix.explain.${tab}`)}</p>
        </div>
      )}
      <Suspense fallback={<ChartSkeleton height={400} label={t("app.loading")} />}>
        {tab === "current" ? <AllocationCharts owners={owners} /> : <Strategy />}
      </Suspense>
    </div>
  );
}

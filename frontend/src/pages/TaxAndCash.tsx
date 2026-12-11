import { lazy, Suspense, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import ChartSkeleton from '../components/skeletons/ChartSkeleton';
import TaxRulesWarning from '../components/TaxRulesWarning';
import { useConfig } from '../ConfigContext';
import { useRouteDocumentTitle } from '../hooks/useRouteDocumentTitle';
import { isModeEnabled } from '../pageManifest';
import { useRoute } from '../RouteContext';
import type { Mode } from '../modes';

export type TaxAndCashTab = 'allowances' | 'harvest' | 'cashDrag';

// One page over two existing modes (#12035). Tax allowances and tax harvest
// are the `taxtools` mode at /tax-tools, cash drag is the `cashdrag` mode at
// /cash-drag, so old links and disabled-tab settings keep working. Only the
// open tab is mounted, so no tab fetches another's data.
const TABS: {
  id: TaxAndCashTab;
  mode: Mode;
  path: string;
  tab?: string;
}[] = [
  { id: 'allowances', mode: 'taxtools', path: '/tax-tools' },
  { id: 'harvest', mode: 'taxtools', path: '/tax-tools', tab: 'harvest' },
  { id: 'cashDrag', mode: 'cashdrag', path: '/cash-drag' },
];

const TaxTools = lazy(() => import('./TaxTools'));
const CashDrag = lazy(() => import('./CashDrag'));

/** The tab's URL, carrying the owner in view to the next tab. */
function tabPath(item: (typeof TABS)[number], owner: string): string {
  const params = new URLSearchParams();
  if (item.tab) params.set('tab', item.tab);
  if (owner) params.set('owner', owner);
  const search = params.toString();
  return search ? `${item.path}?${search}` : item.path;
}

function TabLinks({ tab, owner }: { tab: TaxAndCashTab; owner: string }) {
  const { t } = useTranslation();
  const { tabs, disabledTabs } = useConfig();
  const visible = TABS.filter(
    (item) => item.id === tab || isModeEnabled(item.mode, tabs, disabledTabs)
  );
  if (visible.length < 2) return null;
  return (
    <nav aria-label={t('taxAndCash.tabsLabel')} className="flex flex-wrap gap-2">
      {visible.map((item) => (
        <Link
          key={item.id}
          to={tabPath(item, owner)}
          aria-current={item.id === tab ? 'page' : undefined}
          className={
            item.id === tab
              ? 'rounded bg-blue-700 px-3 py-1 text-white!'
              : 'rounded bg-[var(--surface-muted-bg)] px-3 py-1 text-[var(--surface-card-color)]!'
          }
        >
          {t(`taxAndCash.tabs.${item.id}`)}
        </Link>
      ))}
    </nav>
  );
}

function Shell({
  tab,
  owner,
  children,
}: {
  tab: TaxAndCashTab;
  owner: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { tabs, disabledTabs } = useConfig();
  const mode: Mode = tab === 'cashDrag' ? 'cashdrag' : 'taxtools';
  // The Cash Drag route mounts outside App, which sets titles for its own pages.
  useRouteDocumentTitle(mode);
  // Matches the menu: Cash Drag has its own entry only when Tax Tools is off.
  const title = isModeEnabled('taxtools', tabs, disabledTabs)
    ? 'taxAndCash'
    : mode;

  return (
    <div className="container mx-auto space-y-4 p-4">
      <h1 className="text-2xl md:text-4xl">{t(`app.modes.${title}`)}</h1>
      <TabLinks tab={tab} owner={owner} />
      <TaxRulesWarning />
      <Suspense fallback={<ChartSkeleton height={400} label={t('app.loading')} />}>
        {children}
      </Suspense>
    </div>
  );
}

/** Split out because only /tax-tools is mounted inside the route context. */
function TaxTab({ tab }: { tab: 'allowances' | 'harvest' }) {
  const { selectedOwner } = useRoute();
  return (
    <Shell tab={tab} owner={selectedOwner}>
      <TaxTools section={tab} />
    </Shell>
  );
}

export default function TaxAndCash() {
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  if (pathname.startsWith('/cash-drag')) {
    return (
      <Shell tab="cashDrag" owner={params.get('owner') ?? ''}>
        <CashDrag />
      </Shell>
    );
  }
  return <TaxTab tab={params.get('tab') === 'harvest' ? 'harvest' : 'allowances'} />;
}

import { useEffect, useState } from 'react';
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { getOwners } from '../api';
import { OwnerSelector } from '../components/OwnerSelector';
import { useConfig } from '../ConfigContext';
import { useDefaultOwner } from '../hooks/useDefaultOwner';
import { useRouteDocumentTitle } from '../hooks/useRouteDocumentTitle';
import { isModeEnabled } from '../pageManifest';
import type { Mode } from '../modes';
import type { OwnerSummary } from '../types';
import { sanitizeOwners } from '../utils/owners';
import TradeCompliance from './TradeCompliance';
import UserConfig from './UserConfig';

export type TradingComplianceTab = 'checks' | 'rules';

// One page over two existing modes (#12004), each keeping its own URL and
// disabled-tab setting: Checks at /trade-compliance/:owner, Rules at
// /trading-rules?owner=. The owner travels in the URL, so both tabs show the
// same one.
const TABS: {
  id: TradingComplianceTab;
  mode: Mode;
  path: (owner: string) => string;
}[] = [
  {
    id: 'checks',
    mode: 'trade-compliance',
    path: (owner) =>
      owner
        ? `/trade-compliance/${encodeURIComponent(owner)}`
        : '/trade-compliance',
  },
  {
    id: 'rules',
    mode: 'settings',
    path: (owner) =>
      owner
        ? `/trading-rules?owner=${encodeURIComponent(owner)}`
        : '/trading-rules',
  },
];

function TabLinks({
  tab,
  owner,
}: {
  tab: TradingComplianceTab;
  owner: string;
}) {
  const { t } = useTranslation();
  const { tabs, disabledTabs } = useConfig();
  const visible = TABS.filter(
    (item) => item.id === tab || isModeEnabled(item.mode, tabs, disabledTabs)
  );
  if (visible.length < 2) return null;
  return (
    <nav
      aria-label={t('tradingCompliance.tabsLabel')}
      className="flex flex-wrap gap-2"
    >
      {visible.map((item) => (
        <Link
          key={item.id}
          to={item.path(owner)}
          aria-current={item.id === tab ? 'page' : undefined}
          className={
            item.id === tab
              ? 'rounded bg-blue-700 px-3 py-1 text-white!'
              : 'rounded bg-[var(--surface-muted-bg)] px-3 py-1 text-[var(--surface-card-color)]!'
          }
        >
          {t(`tradingCompliance.tabs.${item.id}`)}
        </Link>
      ))}
    </nav>
  );
}

function useOwners() {
  const [owners, setOwners] = useState<OwnerSummary[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    getOwners()
      .then((os) => setOwners(sanitizeOwners(os)))
      .catch(() => setOwners([]))
      .finally(() => setLoading(false));
  }, []);
  return { owners, loading };
}

type Props = {
  tab?: TradingComplianceTab;
  /** The app-wide owner, used until the URL names one. */
  selectedOwner?: string;
};

export default function TradingCompliance({
  tab = 'checks',
  selectedOwner = '',
}: Props) {
  const { t } = useTranslation();
  const { tabs, disabledTabs } = useConfig();
  const navigate = useNavigate();
  const { owner: pathOwner } = useParams<{ owner?: string }>();
  const [searchParams] = useSearchParams();
  const { owners, loading } = useOwners();
  const requested =
    tab === 'checks'
      ? (pathOwner ?? '')
      : (searchParams.get('owner') ?? selectedOwner);
  // Shared default (#11698). Checks keeps a routed owner while owners load, so
  // its data fetch starts at once.
  const owner =
    useDefaultOwner(owners, requested) || (tab === 'checks' ? requested : '');
  const current = TABS.find((item) => item.id === tab) ?? TABS[0];
  // The Checks route mounts outside App, which sets titles for its own pages.
  useRouteDocumentTitle(current.mode);
  const titleMode = isModeEnabled('trade-compliance', tabs, disabledTabs)
    ? 'trade-compliance'
    : 'settings';
  // Checks mounts outside App, so it supplies the landmark; Rules is already
  // inside App's <main>.
  const Layout = tab === 'checks' ? 'main' : 'div';

  return (
    <Layout className="container mx-auto max-w-4xl space-y-4 p-4">
      <h1 className="text-2xl md:text-4xl">{t(`app.modes.${titleMode}`)}</h1>
      <TabLinks tab={tab} owner={owner} />
      {loading ? (
        <p className="text-[var(--surface-card-color)]">
          {t('userConfig.loadingOwners', 'Loading owners...')}
        </p>
      ) : owners.length === 0 ? (
        <p className="text-[var(--surface-card-color)]">
          {t(
            'userConfig.noOwners',
            'No accounts are available for your account. Contact an administrator if you believe this is an error.'
          )}
        </p>
      ) : (
        <OwnerSelector
          owners={owners}
          selected={owner}
          onSelect={(next) => navigate(current.path(next))}
        />
      )}
      {tab === 'rules' ? (
        <UserConfig owner={owner} />
      ) : (
        owner && <TradeCompliance key={owner} owner={owner} />
      )}
    </Layout>
  );
}

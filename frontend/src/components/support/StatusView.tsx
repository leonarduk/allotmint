import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import AppUpdateSection from '../AppUpdateSection';
import DataSyncSection from '../DataSyncSection';
import McpServerSection from '../McpServerSection';
import SectionCard from '../SectionCard';
import HealthCard from './HealthCard';
import PriceRefreshCard from './PriceRefreshCard';

const RELATED = [
  ['/bots', 'bots'],
  ['/data-quality', 'dataquality'],
  ['/data-sources', 'datasources'],
] as const;

function DataExplorerCard() {
  const { t } = useTranslation();
  return (
    <SectionCard title={t('support.dataExplorer.title')}>
      <p className="mb-2 text-sm text-[var(--surface-muted-color)]">
        {t('support.dataExplorer.description')}
      </p>
      <Link
        to="/data-explorer"
        className="inline-block rounded bg-blue-600 px-4 py-2 text-white hover:bg-blue-700"
      >
        {t('support.dataExplorer.link')}
      </Link>
    </SectionCard>
  );
}

function RelatedPages() {
  const { t } = useTranslation();
  return (
    <nav aria-label={t('support.settings.relatedPages')}>
      <ul className="flex flex-wrap gap-4">
        {RELATED.map(([path, mode]) => (
          <li key={path}>
            <Link to={path} className="text-blue-500 hover:underline">
              {t(`app.modes.${mode}`)}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export default function StatusView({
  onMcpRestarted,
}: {
  onMcpRestarted: () => void;
}) {
  const { t } = useTranslation();
  const online = typeof navigator !== 'undefined' ? navigator.onLine : true;
  return (
    <div className="space-y-6">
      <p>
        <strong>{t('support.online')}</strong>{' '}
        {online ? t('support.onlineYes') : t('support.onlineNo')}
      </p>
      <AppUpdateSection />
      <McpServerSection checkOnDemand onRestarted={onMcpRestarted} />
      <DataSyncSection />
      <PriceRefreshCard />
      <HealthCard />
      <DataExplorerCard />
      <RelatedPages />
    </div>
  );
}

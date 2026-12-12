import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import AppUpdateSection from '../AppUpdateSection';
import DataSyncSection from '../DataSyncSection';
import McpServerSection from '../McpServerSection';
import StatusRollup from './StatusRollup';

// Price refresh moved to Bots and the portfolio health check to Data Quality
// (#11625); each link says what is there.
const RELATED = [
  ['/bots', 'bots'],
  ['/data-quality', 'dataquality'],
  ['/data-sources', 'datasources'],
] as const;

function RelatedPages() {
  const { t } = useTranslation();
  return (
    <nav aria-label={t('support.settings.relatedPages')}>
      <ul className="space-y-2">
        {RELATED.map(([path, mode]) => (
          <li key={path}>
            <Link to={path} className="text-blue-500 hover:underline">
              {t(`app.modes.${mode}`)}
            </Link>
            <p className="text-sm text-[var(--surface-muted-color)]">
              {t(`support.settings.relatedHints.${mode}`)}
            </p>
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
      <StatusRollup />
      <AppUpdateSection />
      <McpServerSection checkOnDemand onRestarted={onMcpRestarted} />
      <DataSyncSection />
      <RelatedPages />
    </div>
  );
}

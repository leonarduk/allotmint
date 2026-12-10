import { useTranslation } from 'react-i18next';
import { usePriceRefresh } from '../PriceRefreshContext';
import SectionCard from './SectionCard';
import RefreshProgress from './RefreshProgress';
import { useRefreshPrices } from './useRefreshPrices';

export default function PriceRefreshCard() {
  const { t } = useTranslation();
  const { lastRefresh } = usePriceRefresh();
  const state = useRefreshPrices();
  const { refreshing, progress, error, refresh } = state;
  let label = t('app.refreshPrices');
  if (refreshing) {
    label =
      progress && progress.total > 0
        ? t('app.refreshingProgress', {
            completed: progress.completed,
            total: progress.total,
          })
        : t('app.refreshing');
  }
  return (
    <SectionCard title={t('support.priceRefresh')}>
      <button
        type="button"
        onClick={() => void refresh()}
        disabled={refreshing}
        className="rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-50"
      >
        {label}
      </button>
      <RefreshProgress state={state} />
      {lastRefresh && (
        <span className="ml-2 text-sm text-[var(--surface-muted-color)]">
          {t('app.last')} {new Date(lastRefresh).toLocaleString()}
        </span>
      )}
      {error && <span className="ml-2 text-sm text-red-600">{error}</span>}
    </SectionCard>
  );
}

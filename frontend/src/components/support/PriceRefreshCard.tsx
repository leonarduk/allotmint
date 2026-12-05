import { useTranslation } from 'react-i18next';
import { usePriceRefresh } from '../../PriceRefreshContext';
import SectionCard from '../SectionCard';
import { type RefreshState, useRefreshPrices } from './useRefreshPrices';

function RefreshProgress({ state }: { state: RefreshState }) {
  const { t } = useTranslation();
  const { refreshing, progress, unavailable } = state;
  if (!refreshing) return null;
  return (
    <>
      {progress && progress.total > 0 && (
        <div className="mt-2" role="status">
          <progress
            className="w-full"
            value={progress.completed}
            max={progress.total}
          />
          {progress.currentTicker && (
            <div className="text-sm text-[var(--surface-muted-color)]">
              {t('app.refreshingTicker', { ticker: progress.currentTicker })}
            </div>
          )}
        </div>
      )}
      {/* Also shown under a bar whose last-known count has gone stale. */}
      {unavailable && (
        <div
          className="mt-2 text-sm text-[var(--surface-muted-color)]"
          role="status"
        >
          {t('app.refreshingDetailUnavailable')}
        </div>
      )}
    </>
  );
}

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

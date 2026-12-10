import { useTranslation } from 'react-i18next';
import type { RefreshState } from './useRefreshPrices';

const NOTE_CLASS = 'text-sm text-[var(--surface-muted-color)]';

/** Progress of a price refresh; renders nothing when there is none to report. */
export default function RefreshProgress({ state }: { state: RefreshState }) {
  const { t } = useTranslation();
  const { refreshing, progress, unavailable, joined, stillRunning } = state;
  if (!refreshing) {
    return stillRunning ? (
      <div className={`mt-2 ${NOTE_CLASS}`} role="status">
        {t('app.refreshStillRunning')}
      </div>
    ) : null;
  }
  // Every ticker fetched, but saving and alert checks still take a while.
  const finishing =
    progress && progress.total > 0 && progress.completed >= progress.total;
  return (
    <>
      {joined && (
        <div className={`mt-2 ${NOTE_CLASS}`} role="status">
          {t('app.refreshAlreadyRunning')}
        </div>
      )}
      {progress && progress.total > 0 && (
        <div className="mt-2" role="status">
          <progress
            className="w-full"
            value={progress.completed}
            max={progress.total}
          />
          {finishing ? (
            <div className={NOTE_CLASS}>{t('app.refreshFinishing')}</div>
          ) : (
            progress.currentTicker && (
              <div className={NOTE_CLASS}>
                {t('app.refreshingTicker', { ticker: progress.currentTicker })}
              </div>
            )
          )}
        </div>
      )}
      {/* Also shown under a bar whose last-known count has gone stale. */}
      {unavailable && (
        <div className={`mt-2 ${NOTE_CLASS}`} role="status">
          {t('app.refreshingDetailUnavailable')}
        </div>
      )}
    </>
  );
}

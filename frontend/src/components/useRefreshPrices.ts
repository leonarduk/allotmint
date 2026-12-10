import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  RefreshRunError,
  RefreshStillRunningError,
  runPriceRefresh,
} from '../lib/priceRefresh';
import { usePriceRefresh } from '../PriceRefreshContext';
import { useRefreshProgress } from './useRefreshProgress';

export function useRefreshPrices() {
  const { t } = useTranslation();
  const { setLastRefresh } = usePriceRefresh();
  const { progress, unavailable, start, stop } = useRefreshProgress();
  const [refreshing, setRefreshing] = useState(false);
  const [joined, setJoined] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // We stopped waiting for a run the server still reports as running.
  const [stillRunning, setStillRunning] = useState(false);

  function describe(e: unknown) {
    if (e instanceof RefreshRunError) {
      return e.reason === 'failed'
        ? t('app.refreshRunFailed')
        : t('app.refreshRunLost');
    }
    return e instanceof Error ? e.message : String(e);
  }

  /** Resolves true once prices are refreshed, false if they are not (yet). */
  async function refresh(): Promise<boolean> {
    setRefreshing(true);
    setJoined(false);
    setError(null);
    setStillRunning(false);
    start();
    try {
      setLastRefresh(await runPriceRefresh(() => setJoined(true)));
      return true;
    } catch (e) {
      if (e instanceof RefreshStillRunningError) {
        console.warn(e.message);
        setStillRunning(true);
      } else {
        console.error('Price refresh failed', e);
        setError(describe(e));
      }
      return false;
    } finally {
      stop();
      setRefreshing(false);
    }
  }

  return {
    refreshing,
    progress,
    unavailable,
    joined,
    stillRunning,
    error,
    refresh,
  };
}

export type RefreshState = ReturnType<typeof useRefreshPrices>;

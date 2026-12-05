import { useState } from 'react';
import { clearGroupInstrumentCache, refreshPrices } from '../../api';
import { usePriceRefresh } from '../../PriceRefreshContext';
import { clearFetchCache } from '../../utils/fetchCache';
import { useRefreshProgress } from './useRefreshProgress';

export function useRefreshPrices() {
  const { setLastRefresh } = usePriceRefresh();
  const { progress, unavailable, start, stop } = useRefreshProgress();
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setRefreshing(true);
    setError(null);
    start();
    try {
      const resp = await refreshPrices();
      // Every cached portfolio/valuation response was computed against the old
      // prices, so drop the lot rather than let the overview render
      // pre-refresh numbers for up to its TTL.
      clearFetchCache();
      clearGroupInstrumentCache();
      setLastRefresh(resp.timestamp ?? new Date().toISOString());
    } catch (e) {
      console.error('Price refresh failed', e);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      stop();
      setRefreshing(false);
    }
  }

  return { refreshing, progress, unavailable, error, refresh };
}

export type RefreshState = ReturnType<typeof useRefreshPrices>;

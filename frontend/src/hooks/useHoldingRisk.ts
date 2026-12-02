import { useCallback, useMemo } from 'react';
import { getScreenerRiskReturn } from '../api';
import {
  RISK_WINDOW_YEARS,
  riskTickers,
  risksFromPayload,
} from '../lib/dividendRisk';
import type { ScreenerRiskReturn } from '../types';
import { useFetch } from './useFetch';

type Result = ScreenerRiskReturn | 'unavailable' | null;

/**
 * 12-month risk figures for the held tickers, loaded apart from the holdings
 * table so it never waits on them. `available` is false when the deployment
 * lacks the engine (HTTP 402).
 */
export function useHoldingRisk(tickers: Iterable<string>) {
  const key = riskTickers(tickers).join(',');
  const fetchRisk = useCallback(async (): Promise<Result> => {
    if (!key) return null;
    try {
      return await getScreenerRiskReturn(key.split(','), {
        years: [RISK_WINDOW_YEARS],
      });
    } catch (e) {
      if ((e as { status?: number }).status === 402) return 'unavailable';
      throw e;
    }
  }, [key]);
  const { data, loading, error } = useFetch(fetchRisk, [fetchRisk]);

  const payload = data === 'unavailable' ? null : data;
  const risks = useMemo(() => risksFromPayload(payload), [payload]);
  return {
    risks,
    riskFree: payload?.risk_free?.[String(RISK_WINDOW_YEARS)] ?? null,
    available: data !== 'unavailable',
    loading,
    error,
  };
}

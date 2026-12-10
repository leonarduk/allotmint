import { useCallback, useState } from 'react';
import type { GainPeriod } from '../lib/gainPeriod';

const GAIN_PERIOD_KEY = 'gainCardPeriod';

const readGainPeriod = (): GainPeriod => {
  try {
    return window.localStorage.getItem(GAIN_PERIOD_KEY) === '1d' ? '1d' : '1y';
  } catch {
    // Storage blocked (private mode, sandbox): fall back to the default.
    return '1y';
  }
};

/** The gain card's period; remembered per browser, 1 year by default (#11953). */
export function useGainPeriod(): [GainPeriod, (period: GainPeriod) => void] {
  const [period, setPeriodState] = useState(readGainPeriod);
  const setPeriod = useCallback((next: GainPeriod) => {
    setPeriodState(next);
    try {
      window.localStorage.setItem(GAIN_PERIOD_KEY, next);
    } catch {
      // Storage blocked: the choice still applies for this page view.
    }
  }, []);
  return [period, setPeriod];
}

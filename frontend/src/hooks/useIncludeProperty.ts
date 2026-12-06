import { useCallback, useState } from 'react';

const INCLUDE_PROPERTY_KEY = 'includePropertyInTotalWorth';

const readIncludeProperty = (): boolean => {
  try {
    return window.localStorage.getItem(INCLUDE_PROPERTY_KEY) === 'true';
  } catch {
    // Storage blocked (private mode, sandbox): fall back to the default, off.
    return false;
  }
};

/** Whether total worth includes property; remembered per browser, off by default (#11788). */
export function useIncludeProperty(): [boolean, (include: boolean) => void] {
  const [include, setIncludeState] = useState(readIncludeProperty);
  const setInclude = useCallback((next: boolean) => {
    setIncludeState(next);
    try {
      window.localStorage.setItem(INCLUDE_PROPERTY_KEY, String(next));
    } catch {
      // Storage blocked: the choice still applies for this page view.
    }
  }, []);
  return [include, setInclude];
}

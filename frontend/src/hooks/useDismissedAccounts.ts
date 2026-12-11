import { useCallback, useEffect, useMemo, useState } from 'react';

const DISMISSED_KEY = 'dataFreshnessDismissed';
// Tells every mounted view that a flag was dismissed or restored.
const CHANGED_EVENT = 'dataFreshnessDismissedChanged';

const readDismissed = (): string[] => {
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(DISMISSED_KEY) ?? '[]'
    );
    return Array.isArray(stored)
      ? stored.filter((k) => typeof k === 'string')
      : [];
  } catch (err) {
    // Storage blocked or hand-edited: nothing is dismissed.
    console.warn('Data freshness: could not read dismissed accounts', err);
    return [];
  }
};

/** Accounts the user has said not to flag, remembered per browser. */
export function useDismissedAccounts(): [Set<string>, (key: string) => void] {
  const [keys, setKeys] = useState(readDismissed);

  useEffect(() => {
    const onChange = (event: Event) =>
      setKeys((event as CustomEvent<string[]>).detail);
    window.addEventListener(CHANGED_EVENT, onChange);
    return () => window.removeEventListener(CHANGED_EVENT, onChange);
  }, []);

  const toggle = useCallback(
    (key: string) => {
      const next = keys.includes(key)
        ? keys.filter((k) => k !== key)
        : [...keys, key];
      try {
        window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
      } catch (err) {
        // The choice still applies until the page is reloaded.
        console.warn('Data freshness: could not save dismissed accounts', err);
      }
      window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: next }));
    },
    [keys]
  );

  const dismissed = useMemo(() => new Set(keys), [keys]);
  return [dismissed, toggle];
}

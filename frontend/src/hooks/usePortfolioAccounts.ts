import { useCallback, useEffect, useState } from 'react';
import { getPortfolio } from '../api';
import type { Account } from '../types';
import type { PortfolioLoader } from '../utils/portfolioLoader';

type Loaded = { owner: string; accounts: Account[] | null };

/**
 * An owner's portfolio accounts. `accounts` is null until they arrive; a failed
 * load sets `failed` so callers never treat missing figures as zero. A result
 * for a previous owner is never returned. `reload` reads the portfolio again.
 */
export function usePortfolioAccounts(
  owner: string,
  load: PortfolioLoader = getPortfolio
): {
  accounts: Account[] | null;
  failed: boolean;
  reload: () => void;
} {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  useEffect(() => {
    setLoaded(null);
    if (!owner) return;
    let cancelled = false;
    load(owner)
      .then((portfolio) => {
        if (!cancelled) setLoaded({ owner, accounts: portfolio.accounts });
      })
      .catch((error: unknown) => {
        console.warn('Could not load portfolio for the snapshot', error);
        if (!cancelled) setLoaded({ owner, accounts: null });
      });
    return () => {
      cancelled = true;
    };
  }, [owner, load, attempt]);
  const current = loaded?.owner === owner ? loaded : null;
  return {
    accounts: current?.accounts ?? null,
    failed: current !== null && current.accounts === null,
    reload,
  };
}

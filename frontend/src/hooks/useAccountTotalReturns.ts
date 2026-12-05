import { useCallback, useEffect, useRef, useState } from 'react';
import * as api from '../api';
import type { AccountTotalReturns, OwnerTotalReturn } from '../types';

type AccountFigures = Pick<
  OwnerTotalReturn,
  'total_return_gbp' | 'total_return_pct'
>;

// ``undefined`` while loading; ``null`` when the request failed.
type Loaded = Record<string, AccountTotalReturns['accounts'] | null>;

const requestKey = (owner: string, days: number) => `${owner}:${days}`;

/**
 * Per-account total returns (#11663), fetched only for the owners whose
 * accounts are on screen. The returned lookup gives ``undefined`` while a
 * figure loads and ``null`` when the account has none: no ledger, a failed
 * request, or an ``account_type`` shared by several of the owner's accounts.
 * A new ``revision`` (the refetched portfolio) discards what was loaded, so an
 * import or edit is reflected.
 */
export function useAccountTotalReturns(
  owners: ReadonlySet<string>,
  windows: readonly number[],
  asOf: string | null,
  revision: unknown
) {
  const [loaded, setLoaded] = useState<Loaded>({});
  const requested = useRef(new Set<string>());
  const generation = useRef(0);

  useEffect(() => {
    generation.current += 1;
    requested.current = new Set();
    setLoaded({});
  }, [asOf, revision]);

  useEffect(() => {
    const current = generation.current;
    for (const owner of owners) {
      for (const days of windows) {
        const key = requestKey(owner, days);
        if (requested.current.has(key)) continue;
        requested.current.add(key);
        const store = (value: Loaded[string]) => {
          if (generation.current === current)
            setLoaded((prev) => ({ ...prev, [key]: value }));
        };
        api
          .getAccountTotalReturns(owner, days, { asOf })
          .then((result) => store(result.accounts))
          .catch((reason) => {
            console.warn(
              `Account total returns unavailable for ${owner} over ${days} days`,
              reason
            );
            store(null);
          });
      }
    }
  }, [owners, windows, asOf, revision]);

  return useCallback(
    (
      owner: string,
      accountType: string,
      days: number
    ): AccountFigures | null | undefined => {
      const accounts = loaded[requestKey(owner, days)];
      if (!accounts) return accounts;
      const wanted = accountType.toLowerCase();
      const matches = accounts.filter(
        (entry) => entry.account_type.toLowerCase() === wanted
      );
      return matches.length === 1 ? matches[0] : null;
    },
    [loaded]
  );
}

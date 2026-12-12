import { useCallback, useSyncExternalStore } from 'react';

import { recordBalanceCheck } from '../api';
import { accountKey } from '../lib/dataFreshness';
import { localDateISO } from '../lib/date';
import type { Account } from '../types';

/**
 * Balance checks confirmed in this session (#12183). The server stores them on
 * the account; this shows them at once in every mounted view, without fetching
 * the portfolios again.
 */
let checks: ReadonlyMap<string, string> = new Map();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const snapshot = () => checks;

function publish(next: ReadonlyMap<string, string>) {
  checks = next;
  listeners.forEach((listener) => listener());
}

/** For tests: forget what was confirmed. */
export const resetBalanceChecks = () => publish(new Map());

/** `accounts` with any check confirmed since they were fetched. */
export const withBalanceChecks = (
  accounts: Account[],
  confirmed: ReadonlyMap<string, string>
): Account[] =>
  accounts.map((account) => {
    const date = confirmed.get(
      accountKey(account.owner ?? '', account.account_type)
    );
    return date ? { ...account, balance_checked: date } : account;
  });

export function useBalanceChecks() {
  const confirmed = useSyncExternalStore(subscribe, snapshot);
  const confirm = useCallback(async (owner: string, accountType: string) => {
    const today = localDateISO();
    await recordBalanceCheck(owner, accountType, today);
    publish(new Map(checks).set(accountKey(owner, accountType), today));
  }, []);
  return [confirmed, confirm] as const;
}

import type { Account, Holding } from '../types';

/**
 * One account as it went into a figure: its value and how old its data is, for
 * "How this is worked out" (#12098). `GET /pension/forecast` returns the same
 * shape (without `owner`) for the accounts it summed into the pot.
 */
export type AccountInput = {
  owner?: string;
  account_type: string;
  display_name?: string | null;
  value_gbp: number;
  last_updated?: string | null;
  /** Oldest price date among its priced holdings; null when none has one. */
  price_date: string | null;
  /** Holdings with units but no pound value, which add nothing to the value. */
  unpriced_count: number;
};

export const isUnpriced = (holding: Holding): boolean =>
  holding.market_value_gbp == null && holding.units !== 0;

const oldestPriceDate = (holdings: Holding[]): string | null =>
  holdings
    .map((holding) => holding.last_price_date)
    .filter((date): date is string => Boolean(date))
    .sort()[0] ?? null;

export function accountInput(account: Account, owner: string): AccountInput {
  const holdings = account.holdings ?? [];
  return {
    owner,
    account_type: account.account_type,
    display_name: account.display_name,
    value_gbp: account.value_estimate_gbp ?? 0,
    last_updated: account.last_updated,
    price_date: oldestPriceDate(holdings),
    unpriced_count: holdings.filter(isUnpriced).length,
  };
}

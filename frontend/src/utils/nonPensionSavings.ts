import type { Account } from '../types';
import { pensionAccountKind } from './accountTypes';

export type NonPensionSavings = {
  /** Combined GBP value (cash plus holdings) of the accounts left out of the forecast. */
  total: number;
  /** Account types holding something with no GBP value (e.g. cash with no FX rate). */
  unvalued: string[];
};

const isUnvalued = (holding: Account['holdings'][number]): boolean =>
  holding.market_value_gbp == null && holding.units !== 0;

/** Whether an account's pound value is missing or leaves something out. */
export const hasUnvaluedMoney = (account: Account): boolean =>
  account.value_estimate_gbp == null ||
  Boolean(account.holdings?.some(isUnvalued));

/**
 * The accounts the snapshot lists as "other accounts": everything that is
 * neither a defined contribution pension (already in the pot) nor a defined
 * benefit scheme (an income promise, not money in an account). Same classifier
 * as the chips, so the total and the list cannot disagree.
 *
 * A holding with no GBP value contributes nothing to `value_estimate_gbp`, so
 * its account is reported in `unvalued` and the total is partial, never
 * silently complete.
 */
export function nonPensionSavings(accounts: Account[]): NonPensionSavings {
  const unvalued: string[] = [];
  let total = 0;
  for (const account of accounts) {
    if (pensionAccountKind(account.account_type) !== 'other') continue;
    const value = account.value_estimate_gbp ?? 0;
    total += value;
    if (
      hasUnvaluedMoney(account) &&
      !unvalued.includes(account.account_type)
    ) {
      unvalued.push(account.account_type);
    }
  }
  return { total, unvalued };
}

/**
 * Whole months the savings would cover at the current monthly budget; `undefined`
 * when there is no budget to divide by (information only, not a projection).
 */
export function savingsRunwayMonths(
  total: number,
  monthlyBudget: number | undefined
): number | undefined {
  if (!monthlyBudget || !Number.isFinite(monthlyBudget) || monthlyBudget <= 0) {
    return undefined;
  }
  return Math.floor(Math.max(total, 0) / monthlyBudget);
}

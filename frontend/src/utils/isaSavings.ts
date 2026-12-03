import { getPortfolio } from '../api';
import { isAdultIsaAccount } from './accountTypes';

export type IsaSavings = { total: number } | { error: string };

async function isaValue(owner: string): Promise<number> {
  const portfolio = await getPortfolio(owner);
  return portfolio.accounts
    .filter((account) => isAdultIsaAccount(account.account_type))
    .reduce((sum, account) => sum + (account.value_estimate_gbp ?? 0), 0);
}

/**
 * Today's value of the ISAs these owners hold. A failure is returned rather
 * than thrown, so the forecast still runs and can say what it left out.
 */
export async function isaSavings(owners: string[]): Promise<IsaSavings> {
  try {
    const values = await Promise.all(owners.map(isaValue));
    return { total: values.reduce((sum, value) => sum + value, 0) };
  } catch (ex) {
    return { error: ex instanceof Error ? ex.message : String(ex) };
  }
}

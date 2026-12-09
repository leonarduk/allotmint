import { getPortfolio } from '../api';
import { nonPensionSavings } from './nonPensionSavings';

export type IsaSavings = { total: number } | { error: string };

async function isaValue(owner: string): Promise<number> {
  const portfolio = await getPortfolio(owner);
  // Same classifier as the household snapshot, so a non-ISA savings account
  // counted there is not silently dropped from the forecast's starting balance.
  return nonPensionSavings(portfolio.accounts).total;
}

/**
 * Today's value of the ISAs and other non-pension accounts these owners hold. A failure is returned rather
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

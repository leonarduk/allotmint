import { getPortfolio } from '../api';
import type { PortfolioLoader } from './portfolioLoader';
import { accountInput, type AccountInput } from './accountInputs';
import { pensionAccountKind } from './accountTypes';
import { nonPensionSavings } from './nonPensionSavings';
const isJuniorIsa = (accountType: string): boolean =>
  accountType
    .trim()
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .includes('jisa');

export type IsaSavings =
  /** `accounts` are the ones added into `total` (#12098). */
  { total: number; accounts?: AccountInput[] } | { error: string };

async function isaAccounts(owner: string, load: PortfolioLoader) {
  const portfolio = await load(owner);
  // Same classifier as the household snapshot, so a non-ISA savings account
  // counted there is not silently dropped from the forecast's starting balance.
  // A Junior ISA belongs to the child, so it is not the holder's own savings.
  const counted = portfolio.accounts.filter(
    (account) =>
      !isJuniorIsa(account.account_type) &&
      pensionAccountKind(account.account_type) === 'other'
  );
  return {
    total: nonPensionSavings(counted).total,
    accounts: counted.map((account) => accountInput(account, owner)),
  };
}

/**
 * Today's value of the ISAs and other non-pension accounts these owners hold. A failure is returned rather
 * than thrown, so the forecast still runs and can say what it left out.
 */
export async function isaSavings(
  owners: string[],
  load: PortfolioLoader = getPortfolio
): Promise<IsaSavings> {
  try {
    const owned = await Promise.all(
      owners.map((owner) => isaAccounts(owner, load))
    );
    return {
      total: owned.reduce((sum, item) => sum + item.total, 0),
      accounts: owned.flatMap((item) => item.accounts),
    };
  } catch (ex) {
    return { error: ex instanceof Error ? ex.message : String(ex) };
  }
}

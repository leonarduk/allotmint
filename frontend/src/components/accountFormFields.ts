/** Shared by the forms that create and edit an account. */
import type { Account, IsaKind } from '../types';

export const ISA_KINDS: IsaKind[] = ['stocks_and_shares', 'cash'];
export const DISPLAY_NAME_MAX_LENGTH = 60;
export const PROVIDER_NAME_MAX_LENGTH = 60;
export const FIELD_CLASS =
  'w-full rounded border border-gray-700 bg-gray-800 p-2 text-white';

/**
 * The kinds a form may offer for an account of this kind. A cash ISA may only
 * stay cash: its ledger accepts cash movements alone, so re-labelling it as
 * stocks & shares would leave transactions the kind does not allow (#11615).
 */
export function offeredIsaKinds(current: IsaKind | '' | null | undefined): IsaKind[] {
  return current === 'cash' ? ['cash'] : ISA_KINDS;
}

/** What an account may be held in; mirrors backend common/account_currency.py (#11662). */
export const ACCOUNT_CURRENCIES = ['GBP', 'USD', 'EUR'];

export const accountCurrency = (account: Pick<Account, 'currency'>): string =>
  account.currency?.trim().toUpperCase() || 'GBP';

/** GBP (or a pence account): the only accounts the pounds-only ledger can record. */
export const isSterling = (currency: string): boolean =>
  currency === 'GBP' || currency === 'GBX';

/** UK ISA rules keep an ISA's cash in sterling; any account type naming `isa` is one. */
export const isIsaType = (accountType: string): boolean =>
  accountType.toLowerCase().includes('isa');

/** The cash a non-sterling account holds in its own currency. */
export function nativeCash(account: Pick<Account, 'currency' | 'holdings'>): number {
  const ticker = `CASH.${accountCurrency(account)}`;
  return (account.holdings ?? [])
    .filter((holding) => holding.ticker?.toUpperCase() === ticker)
    .reduce((sum, holding) => sum + (holding.units ?? 0), 0);
}

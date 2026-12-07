import type { Account } from '../types';
import { accountLabel, pensionAccountKind } from './accountTypes';
import { nonPensionSavings } from './nonPensionSavings';

export type SnapshotLine = { key: string; label: string; value: number | null };

export type PersonSnapshot = {
  pensionLines: SnapshotLine[];
  savingsLines: SnapshotLine[];
  pensionTotal: number;
  savingsTotal: number;
  /** Labels of accounts holding something with no pound value, so totals are partial. */
  unvalued: string[];
};

const sumValues = (accounts: Account[]): number =>
  accounts.reduce((sum, account) => sum + (account.value_estimate_gbp ?? 0), 0);

const toLine = (account: Account, index: number): SnapshotLine => ({
  key: `${account.account_type}-${index}`,
  label: accountLabel(account),
  value: account.value_estimate_gbp ?? null,
});

/**
 * One person's snapshot figures from their portfolio. Defined benefit schemes
 * are in neither list: they are an income promise, not money.
 */
export function personSnapshot(accounts: Account[]): PersonSnapshot {
  const pensions = accounts.filter(
    (a) => pensionAccountKind(a.account_type) === 'defined-contribution'
  );
  const savings = accounts.filter(
    (a) => pensionAccountKind(a.account_type) === 'other'
  );
  // `nonPensionSavings` skips pensions, so pensions are checked one by one
  // under a type it will read.
  const unvalued = accounts
    .filter((a) => pensionAccountKind(a.account_type) !== 'defined-benefit')
    .filter(
      (a) =>
        nonPensionSavings([{ ...a, account_type: 'savings' }]).unvalued.length
    )
    .map(accountLabel);
  return {
    pensionLines: pensions.map(toLine),
    savingsLines: savings.map(toLine),
    pensionTotal: sumValues(pensions),
    savingsTotal: nonPensionSavings(accounts).total,
    unvalued,
  };
}

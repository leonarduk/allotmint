import { getBotRuns, getTransactions, type BotRun } from '../api';
import type { Transaction } from '../types';
import { RECONCILIATION_BOT_ID } from './dataFreshness';

// The run store keeps this many runs per bot (backend/bots/runs.py MAX_RUNS).
const RUN_HISTORY = 50;

export type FreshnessSources = {
  /** Rows per owner (lower-case); an owner whose request failed is absent. */
  transactions: Map<string, Transaction[]>;
  /** Null when the run history could not be loaded. */
  runs: BotRun[] | null;
};

/** The settled list, or null (logged) when the request failed or sent something else. */
function listOrNull<T>(
  result: PromiseSettledResult<unknown>,
  what: string
): T[] | null {
  if (result.status === 'fulfilled' && Array.isArray(result.value)) {
    return result.value as T[];
  }
  const problem = result.status === 'rejected' ? result.reason : result.value;
  console.warn(`Data freshness: ${what} unavailable`, problem);
  return null;
}

/** The transactions and reconciliation runs that account freshness is read from. */
export async function loadFreshnessSources(
  owners: string[]
): Promise<FreshnessSources> {
  const [runs, ...ledgers] = await Promise.allSettled([
    (async () => getBotRuns(RECONCILIATION_BOT_ID, RUN_HISTORY))(),
    ...owners.map(async (owner) => getTransactions({ owner })),
  ]);
  const transactions = new Map<string, Transaction[]>();
  ledgers.forEach((result, index) => {
    const rows = listOrNull<Transaction>(result, 'transactions');
    if (rows) transactions.set(owners[index].toLowerCase(), rows);
  });
  return { transactions, runs: listOrNull<BotRun>(runs, 'reconciliations') };
}

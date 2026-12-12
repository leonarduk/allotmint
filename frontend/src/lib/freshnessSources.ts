import { getBotRuns, getLatestTransactionDates, type BotRun } from '../api';
import { accountKey, RECONCILIATION_BOT_ID } from './dataFreshness';
import { localDateISO } from './date';

// The run store keeps this many runs per bot (backend/bots/runs.py MAX_RUNS).
const RUN_HISTORY = 50;

export type FreshnessSources = {
  /**
   * Latest transaction date per account key, per owner (lower-case); an owner
   * whose request failed is absent.
   */
  transactions: Map<string, Map<string, string>>;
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

/**
 * The latest transaction dates and reconciliation runs that account freshness
 * is read from. Only one date per account is requested, never a full ledger.
 */
export async function loadFreshnessSources(
  owners: string[]
): Promise<FreshnessSources> {
  const today = localDateISO();
  const [runs, ...ledgers] = await Promise.allSettled([
    (async () => getBotRuns(RECONCILIATION_BOT_ID, RUN_HISTORY))(),
    ...owners.map(async (owner) => getLatestTransactionDates(owner, today)),
  ]);
  const transactions = new Map<string, Map<string, string>>();
  ledgers.forEach((result, index) => {
    if (result.status === 'rejected' || !result.value) {
      console.warn('Data freshness: transactions unavailable', result);
      return;
    }
    const owner = owners[index];
    const dates = new Map<string, string>();
    for (const [account, day] of Object.entries(result.value)) {
      dates.set(accountKey(owner, account), day);
    }
    transactions.set(owner.toLowerCase(), dates);
  });
  return { transactions, runs: listOrNull<BotRun>(runs, 'reconciliations') };
}

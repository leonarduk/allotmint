import {
  clearGroupInstrumentCache,
  getRefreshPricesProgress,
  refreshPrices,
} from '../api';
import { clearFetchCache } from '../utils/fetchCache';

export const COMPLETION_POLL_MS = 1000;
// Polls in a row that may fail before the server is treated as gone.
export const MAX_FAILED_POLLS = 30;

/** A background refresh that did not finish: it failed, or the server lost it. */
export class RefreshRunError extends Error {
  readonly reason: 'failed' | 'lost';

  constructor(reason: 'failed' | 'lost') {
    super(`Price refresh ${reason}`);
    this.reason = reason;
  }
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => globalThis.setTimeout(resolve, ms));

/**
 * Wait for as long as the server says the run is in progress (#11952): a slow
 * run is not a failure, so there is deliberately no overall time limit.
 */
async function waitForRun(runId: string): Promise<string | null> {
  let failedPolls = 0;
  for (;;) {
    await sleep(COMPLETION_POLL_MS);
    let run;
    try {
      run = (await getRefreshPricesProgress(runId)).run;
      failedPolls = 0;
    } catch (e) {
      failedPolls += 1;
      if (failedPolls >= MAX_FAILED_POLLS) throw e;
      continue;
    }
    if (run?.state === 'ok') return run.timestamp;
    if (run?.state === 'failed') throw new RefreshRunError('failed');
    if (run?.state !== 'running') throw new RefreshRunError('lost');
  }
}

/**
 * Refresh held and watched prices and resolve with the refresh time once done.
 * Runs to the end even if the caller unmounts, so the caches are still dropped.
 *
 * `onJoined` is called if a refresh was already running and this one waits for it.
 */
export async function runPriceRefresh(onJoined?: () => void): Promise<string> {
  const resp = await refreshPrices();
  let timestamp = resp.timestamp;
  if (resp.status === 'running' && resp.run_id) {
    if (resp.joined) onJoined?.();
    timestamp = await waitForRun(resp.run_id);
  }
  // Every cached portfolio/valuation response was computed against the old
  // prices, so drop the lot rather than let a page render pre-refresh numbers
  // for up to its TTL.
  clearFetchCache();
  clearGroupInstrumentCache();
  return timestamp ?? new Date().toISOString();
}

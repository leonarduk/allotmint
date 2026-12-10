import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '@/api';
import {
  COMPLETION_POLL_MS,
  MAX_FAILED_POLLS,
  MAX_TOTAL_WAIT_MS,
  RefreshRunError,
  RefreshStillRunningError,
  runPriceRefresh,
} from '@/lib/priceRefresh';

type Progress = Awaited<ReturnType<typeof api.getRefreshPricesProgress>>;

const progress = (
  state: NonNullable<Progress['run']>['state'],
  timestamp: string | null = null
): Progress => ({
  running: state === 'running',
  total: 10,
  completed: 5,
  current_ticker: null,
  run: { state, timestamp },
});

function startRun(joined = false) {
  return vi
    .spyOn(api, 'refreshPrices')
    .mockResolvedValue({ status: 'running', run_id: 'r1', joined });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('runPriceRefresh', () => {
  it('keeps waiting well past the request timeout for a slow run (#11952)', async () => {
    startRun();
    const poll = vi
      .spyOn(api, 'getRefreshPricesProgress')
      .mockResolvedValue(progress('running'));
    const done = vi.fn();
    void runPriceRefresh().then(done);

    await vi.advanceTimersByTimeAsync(20 * 60 * 1000);
    expect(done).not.toHaveBeenCalled();

    poll.mockResolvedValue(progress('ok', '2026-01-02T00:00:00Z'));
    await vi.advanceTimersByTimeAsync(COMPLETION_POLL_MS);
    expect(done).toHaveBeenCalledWith('2026-01-02T00:00:00Z');
    expect(poll).toHaveBeenLastCalledWith('r1');
  });

  it('stops polling a run that outlasts the total wait (#11965)', async () => {
    startRun();
    const poll = vi
      .spyOn(api, 'getRefreshPricesProgress')
      .mockResolvedValue(progress('running'));
    const failure = runPriceRefresh().catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(MAX_TOTAL_WAIT_MS);
    const error = await failure;

    expect(error).toBeInstanceOf(RefreshStillRunningError);
    expect(error).not.toBeInstanceOf(RefreshRunError);
    expect(error).toMatchObject({ runId: 'r1' });
    const polls = poll.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * COMPLETION_POLL_MS);
    expect(poll).toHaveBeenCalledTimes(polls);
  });

  it('takes the result of a run that finished as the cap was reached', async () => {
    startRun();
    const deadline = Date.now() + MAX_TOTAL_WAIT_MS;
    vi.spyOn(api, 'getRefreshPricesProgress').mockImplementation(async () =>
      Date.now() < deadline
        ? progress('running')
        : progress('ok', '2026-01-02T00:00:00Z')
    );
    const result = runPriceRefresh();

    await vi.advanceTimersByTimeAsync(MAX_TOTAL_WAIT_MS);

    await expect(result).resolves.toBe('2026-01-02T00:00:00Z');
  });

  it('says when it joined a refresh that was already running', async () => {
    startRun(true);
    vi.spyOn(api, 'getRefreshPricesProgress').mockResolvedValue(progress('ok'));
    const onJoined = vi.fn();
    const result = runPriceRefresh(onJoined);

    await vi.advanceTimersByTimeAsync(COMPLETION_POLL_MS);

    await expect(result).resolves.toEqual(expect.any(String));
    expect(onJoined).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['failed', 'failed'],
    ['unknown', 'lost'],
  ] as const)('rejects a %s run', async (state, reason) => {
    startRun();
    vi.spyOn(api, 'getRefreshPricesProgress').mockResolvedValue(
      progress(state)
    );
    const rejected = expect(runPriceRefresh()).rejects.toMatchObject({
      reason,
    });

    await vi.advanceTimersByTimeAsync(COMPLETION_POLL_MS);
    await rejected;
  });

  it('tolerates failed polls, but not an unreachable server', async () => {
    startRun();
    const poll = vi
      .spyOn(api, 'getRefreshPricesProgress')
      .mockRejectedValue(new Error('offline'));
    const rejected = expect(runPriceRefresh()).rejects.toThrow('offline');

    await vi.advanceTimersByTimeAsync(COMPLETION_POLL_MS * MAX_FAILED_POLLS);

    await rejected;
    expect(poll).toHaveBeenCalledTimes(MAX_FAILED_POLLS);
  });

  it('does not poll when the backend refreshed before answering', async () => {
    vi.spyOn(api, 'refreshPrices').mockResolvedValue({
      status: 'ok',
      timestamp: '2026-01-02T00:00:00Z',
    });
    const poll = vi.spyOn(api, 'getRefreshPricesProgress');

    await expect(runPriceRefresh()).resolves.toBe('2026-01-02T00:00:00Z');
    expect(poll).not.toHaveBeenCalled();
  });
});

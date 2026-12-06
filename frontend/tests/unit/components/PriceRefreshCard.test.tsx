import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockRefreshPrices = vi.hoisted(() => vi.fn());
const mockGetRefreshPricesProgress = vi.hoisted(() => vi.fn());
const mockClearFetchCache = vi.hoisted(() => vi.fn());

vi.mock('@/utils/fetchCache', async () => {
  const actual =
    await vi.importActual<typeof import('@/utils/fetchCache')>(
      '@/utils/fetchCache'
    );
  return { ...actual, clearFetchCache: mockClearFetchCache };
});

vi.mock('@/api', async () => {
  const actual = await vi.importActual<typeof import('@/api')>('@/api');
  return {
    ...actual,
    refreshPrices: mockRefreshPrices,
    getRefreshPricesProgress: mockGetRefreshPricesProgress,
  };
});

import PriceRefreshCard from '@/components/PriceRefreshCard';
import en from '@/locales/en/translation.json';

// Moved from the Support page to Bots (#11625); these tests moved with it.
function renderCard() {
  return render(<PriceRefreshCard />);
}

async function expandSection(title: string) {
  const heading = await screen.findByRole('heading', { name: title });
  const trigger = within(heading.parentElement as HTMLElement).getByLabelText(
    'Expand'
  );
  await act(async () => {
    await userEvent.click(trigger);
  });
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mockRefreshPrices.mockResolvedValue({ status: 'ok', tickers: 0 });
  mockGetRefreshPricesProgress.mockResolvedValue({
    running: false,
    total: 0,
    completed: 0,
    current_ticker: null,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('PriceRefreshCard', () => {
  it('shows incremental progress while refreshing prices, not just a static label (#8015)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    let resolveRefresh: (v: { status: string; tickers: number }) => void;
    mockRefreshPrices.mockReturnValue(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      })
    );
    mockGetRefreshPricesProgress.mockResolvedValue({
      running: true,
      total: 47,
      completed: 12,
      current_ticker: 'AAPL.L',
    });

    renderCard();
    await expandSection(en.support.priceRefresh);

    const btn = await screen.findByRole('button', {
      name: en.app.refreshPrices,
    });
    await act(async () => {
      await userEvent.click(btn);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    expect(
      await screen.findByRole('button', {
        name: 'Refreshing… (12/47)',
      })
    ).toBeInTheDocument();
    expect(screen.getByText('Fetching AAPL.L…')).toBeInTheDocument();

    // Live progress on every poll never trips the #8055 fallback message.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400 * 5);
    });
    expect(
      screen.queryByText(en.app.refreshingDetailUnavailable)
    ).not.toBeInTheDocument();

    await act(async () => {
      resolveRefresh!({ status: 'ok', tickers: 47 });
      await Promise.resolve();
    });

    expect(
      await screen.findByRole('button', { name: en.app.refreshPrices })
    ).toBeInTheDocument();
  });

  it('clears the fetch cache after a successful price refresh (#7679)', async () => {
    renderCard();
    await expandSection(en.support.priceRefresh);

    const btn = await screen.findByRole('button', {
      name: en.app.refreshPrices,
    });
    expect(mockClearFetchCache).not.toHaveBeenCalled();
    await act(async () => {
      await userEvent.click(btn);
    });

    expect(
      await screen.findByRole('button', { name: en.app.refreshPrices })
    ).toBeInTheDocument();
    expect(mockRefreshPrices).toHaveBeenCalledTimes(1);
    expect(mockClearFetchCache).toHaveBeenCalledTimes(1);
  });

  it('keeps the fetch cache when the price refresh fails', async () => {
    mockRefreshPrices.mockRejectedValue(new Error('refresh failed'));
    renderCard();
    await expandSection(en.support.priceRefresh);

    const btn = await screen.findByRole('button', {
      name: en.app.refreshPrices,
    });
    await act(async () => {
      await userEvent.click(btn);
    });

    expect(await screen.findByText(/refresh failed/)).toBeInTheDocument();
    expect(mockClearFetchCache).not.toHaveBeenCalled();
  });

  it('falls back to the static refreshing label when progress polling fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    let resolveRefresh: (v: { status: string; tickers: number }) => void;
    mockRefreshPrices.mockReturnValue(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      })
    );
    mockGetRefreshPricesProgress.mockRejectedValue(new Error('network error'));

    renderCard();
    await expandSection(en.support.priceRefresh);

    const btn = await screen.findByRole('button', {
      name: en.app.refreshPrices,
    });
    await act(async () => {
      await userEvent.click(btn);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    expect(
      await screen.findByRole('button', { name: en.app.refreshing })
    ).toBeInTheDocument();

    await act(async () => {
      resolveRefresh!({ status: 'ok', tickers: 0 });
      await Promise.resolve();
    });

    expect(
      await screen.findByRole('button', { name: en.app.refreshPrices })
    ).toBeInTheDocument();
  });

  it('says progress detail is unavailable when polls land on an idle instance (#8055)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    let resolveRefresh: (v: { status: string; tickers: number }) => void;
    mockRefreshPrices.mockReturnValue(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      })
    );
    // The refresh runs on one Lambda instance; the polls hit another whose
    // independent in-memory tracker is still at its idle default.
    const idle = {
      running: false,
      total: 0,
      completed: 0,
      current_ticker: null,
    };
    mockGetRefreshPricesProgress.mockResolvedValue(idle);

    renderCard();
    await expandSection(en.support.priceRefresh);

    const btn = await screen.findByRole('button', {
      name: en.app.refreshPrices,
    });
    await act(async () => {
      await userEvent.click(btn);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400 * 4);
    });
    expect(
      screen.queryByText(en.app.refreshingDetailUnavailable)
    ).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(
      screen.getByText(en.app.refreshingDetailUnavailable)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: en.app.refreshing })
    ).toBeInTheDocument();

    // A later poll reaching the busy instance switches back to real progress.
    mockGetRefreshPricesProgress.mockResolvedValue({
      running: true,
      total: 10,
      completed: 3,
      current_ticker: 'VOD.L',
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(
      await screen.findByRole('button', { name: 'Refreshing… (3/10)' })
    ).toBeInTheDocument();
    expect(
      screen.queryByText(en.app.refreshingDetailUnavailable)
    ).not.toBeInTheDocument();

    await act(async () => {
      resolveRefresh!({ status: 'ok', tickers: 10 });
      await Promise.resolve();
    });

    expect(
      await screen.findByRole('button', { name: en.app.refreshPrices })
    ).toBeInTheDocument();
    expect(
      screen.queryByText(en.app.refreshingDetailUnavailable)
    ).not.toBeInTheDocument();
  });

  it('flags last known progress as stale when later polls hit an idle instance', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    mockRefreshPrices.mockReturnValue(new Promise(() => {})); // never resolves
    const idle = {
      running: false,
      total: 0,
      completed: 0,
      current_ticker: null,
    };
    mockGetRefreshPricesProgress
      .mockResolvedValueOnce(idle)
      .mockResolvedValueOnce(idle)
      .mockResolvedValueOnce(idle)
      .mockResolvedValueOnce(idle)
      .mockResolvedValueOnce({
        running: true,
        total: 10,
        completed: 4,
        current_ticker: 'VOD.L',
      })
      .mockResolvedValue(idle);

    renderCard();
    await expandSection(en.support.priceRefresh);

    const btn = await screen.findByRole('button', {
      name: en.app.refreshPrices,
    });
    await act(async () => {
      await userEvent.click(btn);
    });

    // 4 empty polls then 1 good poll: the good poll resets the empty count,
    // so 4 further empty polls are not yet enough to flag it as stale.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400 * 9);
    });
    expect(
      screen.getByRole('button', { name: 'Refreshing… (4/10)' })
    ).toBeInTheDocument();
    expect(
      screen.queryByText(en.app.refreshingDetailUnavailable)
    ).not.toBeInTheDocument();

    // The 5th empty poll since the good one flags the frozen count.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(
      screen.getByRole('button', { name: 'Refreshing… (4/10)' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(en.app.refreshingDetailUnavailable)
    ).toBeInTheDocument();
  });

  it('treats repeated poll failures as progress detail unavailable, until the refresh ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    let resolveRefresh: (v: { status: string; tickers: number }) => void;
    mockRefreshPrices.mockReturnValue(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      })
    );
    mockGetRefreshPricesProgress.mockRejectedValue(new Error('network error'));

    renderCard();
    await expandSection(en.support.priceRefresh);

    const btn = await screen.findByRole('button', {
      name: en.app.refreshPrices,
    });
    await act(async () => {
      await userEvent.click(btn);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400 * 5);
    });
    expect(
      screen.getByText(en.app.refreshingDetailUnavailable)
    ).toBeInTheDocument();

    await act(async () => {
      resolveRefresh!({ status: 'ok', tickers: 0 });
      await Promise.resolve();
    });

    expect(
      await screen.findByRole('button', { name: en.app.refreshPrices })
    ).toBeInTheDocument();
    expect(
      screen.queryByText(en.app.refreshingDetailUnavailable)
    ).not.toBeInTheDocument();
  });

  it('stops polling for progress once the component unmounts mid-refresh', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    mockRefreshPrices.mockReturnValue(new Promise(() => {})); // never resolves
    mockGetRefreshPricesProgress.mockResolvedValue({
      running: true,
      total: 10,
      completed: 1,
      current_ticker: 'AAPL.L',
    });

    const { unmount } = renderCard();
    await expandSection(en.support.priceRefresh);

    const btn = await screen.findByRole('button', {
      name: en.app.refreshPrices,
    });
    await act(async () => {
      await userEvent.click(btn);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    const callsBeforeUnmount = mockGetRefreshPricesProgress.mock.calls.length;
    expect(callsBeforeUnmount).toBeGreaterThan(0);

    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(mockGetRefreshPricesProgress.mock.calls.length).toBe(
      callsBeforeUnmount
    );
  });
});

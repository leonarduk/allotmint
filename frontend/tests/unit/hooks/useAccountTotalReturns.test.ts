import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as api from '../../../src/api';
import { useAccountTotalReturns } from '../../../src/hooks/useAccountTotalReturns';

const OWNERS = new Set(['alice']);
const WINDOWS = [365];

const figures = (accountType: string, gbp: number) => ({
  account_type: accountType,
  total_return_gbp: gbp,
  total_return_pct: 0.01,
});

const respondWith = (...accounts: ReturnType<typeof figures>[]) =>
  vi
    .spyOn(api, 'getAccountTotalReturns')
    .mockResolvedValue({ owner: 'alice', days: 365, accounts });

const render = () =>
  renderHook(
    ({ asOf, revision }: { asOf: string | null; revision: object }) =>
      useAccountTotalReturns(OWNERS, WINDOWS, asOf, revision),
    { initialProps: { asOf: null as string | null, revision: {} } }
  );

describe('useAccountTotalReturns (#11663)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('refetches when the portfolio or the pricing date changes', async () => {
    const request = respondWith(figures('isa', 10));
    const { result, rerender } = render();
    const gbp = () => result.current('alice', 'ISA', 365)?.total_return_gbp;
    await waitFor(() => expect(gbp()).toBe(10));

    const revision = {};
    request.mockResolvedValue({
      owner: 'alice',
      days: 365,
      accounts: [figures('isa', 20)],
    });
    rerender({ asOf: null, revision });
    await waitFor(() => expect(gbp()).toBe(20));

    rerender({ asOf: '2026-01-02', revision });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    expect(request).toHaveBeenLastCalledWith('alice', 365, {
      asOf: '2026-01-02',
    });
  });

  it('gives no figure when two accounts share an account type', async () => {
    respondWith(figures('isa', 10), figures('ISA', 20), figures('sipp', 30));
    const { result } = render();

    await waitFor(() =>
      expect(result.current('alice', 'sipp', 365)?.total_return_gbp).toBe(30)
    );
    expect(result.current('alice', 'isa', 365)).toBeNull();
  });
});

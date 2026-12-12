import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { usePlanGaps, type PlanPerson } from '@/hooks/usePlanGaps';

const api = vi.hoisted(() => ({
  getPortfolio: vi.fn(),
  getAllowances: vi.fn(),
  getPensionProfile: vi.fn(),
  getRetirementReadinessLatest: vi.fn(),
  getRetirementReadinessHistory: vi.fn(),
  getLatestTransactionDates: vi.fn(),
  getBotRuns: vi.fn(),
}));

vi.mock('@/api', async () => ({
  ...(await vi.importActual<typeof import('@/api')>('@/api')),
  ...api,
}));

const people: PlanPerson[] = [{ owner: 'alex', name: 'Alex Example' }];
const base = { owner: 'alex', settings: {}, people, forecasts: [{}] };

describe('plan gaps and the shared portfolio loader (#12122)', () => {
  const shared = vi.fn();

  beforeEach(() => {
    for (const mock of Object.values(api)) mock.mockReset();
    api.getPortfolio.mockResolvedValue({ accounts: [] });
    api.getAllowances.mockResolvedValue({});
    api.getPensionProfile.mockResolvedValue({});
    api.getRetirementReadinessLatest.mockResolvedValue(null);
    api.getRetirementReadinessHistory.mockResolvedValue([]);
    api.getLatestTransactionDates.mockResolvedValue({});
    api.getBotRuns.mockResolvedValue([]);
    shared.mockReset();
    shared.mockResolvedValue({ accounts: [] });
  });

  it("takes the view's copy on the first check", async () => {
    renderHook(() => usePlanGaps(base, 0, shared));
    await waitFor(() => expect(shared).toHaveBeenCalledWith('alex'));
    expect(api.getPortfolio).not.toHaveBeenCalled();
  });

  it('reads again once the account data has changed', async () => {
    renderHook(() => usePlanGaps(base, 1, shared));
    await waitFor(() => expect(api.getPortfolio).toHaveBeenCalledWith('alex'));
    expect(shared).not.toHaveBeenCalled();
  });
});

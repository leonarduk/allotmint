import { afterEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ getPensionPlanHistory: vi.fn() }));
vi.mock('@/api', () => api);

import {
  checkKeys,
  clearedCount,
  settingsChangedSince,
} from '@/utils/planSinceVisit';

const inputs = { people: [{ owner: 'alex' }] };
const baseline = (checks?: string[]) => ({
  recorded_at: '2026-11-01T09:00:00+00:00',
  as_of: '2026-11-01',
  verdict: {} as never,
  inputs,
  change: null,
  checks,
});
const SINCE = '2026-11-01T09:00:00+00:00';
const history = (at: string, undone = false) => ({
  locked: false,
  entries: [{ id: '1', at, changes: [], undone }],
});

afterEach(() => vi.resetAllMocks());

describe('what was cleared or changed since the last check (#12188)', () => {
  it('counts the earlier gaps that are gone, not the new ones', () => {
    const now = checkKeys([
      { kind: 'readinessStale', runDate: '2026-01-01' },
      { kind: 'noDob', owner: 'alex', name: 'Alex' },
    ]);
    expect(now).toEqual(['readiness', 'noDob:alex']);
    const before = ['readiness', 'noBudget:alex', 'unknownCharges'];
    expect(clearedCount(baseline(before), now, inputs)).toBe(2);
  });

  it('does not count a check it could not run this time as cleared', () => {
    const before = ['contributionsBelow:alex', 'readiness', 'noBudget:alex'];
    expect(
      clearedCount(baseline(before), [], inputs, [
        'contributionsBelow',
        'readinessMissing',
      ])
    ).toBe(1);
    expect(checkKeys([{ kind: 'datesUnchecked' }])).toEqual([]);
  });

  it('claims nothing with no earlier checks or other people in the plan', () => {
    expect(clearedCount(baseline(), [], inputs)).toBeNull();
    expect(
      clearedCount(baseline(['readiness']), [], {
        people: [{ owner: 'alex' }, { owner: 'sam' }],
      })
    ).toBeNull();
  });

  it('reads the change log for changes after the earlier check', async () => {
    api.getPensionPlanHistory.mockResolvedValue(
      history('2026-11-02T00:00:00Z')
    );
    await expect(settingsChangedSince(['alex'], SINCE)).resolves.toBe(true);
    api.getPensionPlanHistory.mockResolvedValue(
      history('2026-10-02T00:00:00Z')
    );
    await expect(settingsChangedSince(['alex'], SINCE)).resolves.toBe(false);
    api.getPensionPlanHistory.mockResolvedValue(
      history('2026-11-02T00:00:00Z', true)
    );
    await expect(settingsChangedSince(['alex'], SINCE)).resolves.toBe(false);
  });

  it('says unknown when the change log cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    api.getPensionPlanHistory.mockRejectedValue(new Error('503'));
    await expect(settingsChangedSince(['alex'], SINCE)).resolves.toBeNull();
  });
});

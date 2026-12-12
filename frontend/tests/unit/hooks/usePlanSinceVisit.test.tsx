import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { usePlanSinceVisit } from '@/hooks/usePlanSinceVisit';
import {
  publishPlanSinceVisit,
  usePlanSinceVisitFeed,
} from '@/lib/planVerdictFeed';
import type { TrackedVisit } from '@/utils/planVerdictHistory';
import type { SavedPlan } from '@/utils/savedPlan';

const mocks = vi.hoisted(() => ({
  recordPlanVerdict: vi.fn(),
  getPensionPlanHistory: vi.fn(),
  trackPlanVerdict: vi.fn(),
}));

vi.mock('@/api', () => mocks);
vi.mock('@/utils/planVerdictHistory', () => ({
  trackPlanVerdict: mocks.trackPlanVerdict,
}));

const saved = {
  kind: 'ready',
  owner: 'alex',
  partner: '',
} as unknown as SavedPlan;
const checked = { gaps: [], unchecked: [] };
const verdict = { run_out_year: null, end_year: 2065, lowest_money_gbp: 1_100 };

/** A visit whose earlier verdict was `baseline`, once the plan has run. */
function visit(baseline: TrackedVisit['baseline']) {
  mocks.recordPlanVerdict.mockResolvedValue({});
  mocks.trackPlanVerdict.mockImplementation(
    async (_saved, _deps, onTracked) => {
      onTracked({ baseline, snapshot: { verdict, inputs: {}, change: null } });
      return null;
    }
  );
  return renderHook(() => {
    usePlanSinceVisit(saved, checked);
    return usePlanSinceVisitFeed();
  });
}

describe('usePlanSinceVisit (#12188)', () => {
  afterEach(() => {
    cleanup();
    publishPlanSinceVisit(null);
    vi.clearAllMocks();
  });

  it('publishes the plan with nothing to compare on a first visit', async () => {
    const { result } = visit(null);
    await waitFor(() =>
      expect(result.current).toEqual({
        current: verdict,
        change: null,
        cleared: null,
        settingsChanged: null,
      })
    );
    expect(mocks.getPensionPlanHistory).not.toHaveBeenCalled();
  });

  it('publishes nothing when the earlier verdict could not be read', async () => {
    const { result } = visit(undefined);
    // The checks are stored once the visit is tracked, so this waits for that.
    await waitFor(() => expect(mocks.recordPlanVerdict).toHaveBeenCalled());
    expect(result.current).toBeNull();
  });
});

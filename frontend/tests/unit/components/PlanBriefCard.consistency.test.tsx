import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PlanBriefCard from '@/components/PlanBriefCard';
import type { PlanBrief } from '@/types';

const api = vi.hoisted(() => ({
  getLatestPlanBrief: vi.fn(),
  getPlanBrief: vi.fn(),
  listPlanBriefs: vi.fn(),
  runPlanBrief: vi.fn(),
}));
vi.mock('@/api', () => api);

const isoDaysAgo = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

const brief = (over: Partial<PlanBrief> = {}, matches: boolean | null = true) =>
  ({
    id: 'b1',
    owner: 'demo',
    as_of: isoDaysAgo(0),
    generated_at: '',
    drift: {
      basis: 'plan',
      tolerance_pct: 5,
      total_value_gbp: 1000,
      rows: [
        {
          class: 'equity',
          label: 'Equity',
          current_value_gbp: 600,
          current_pct: 60,
          target_pct: 50,
          drift_pp: 10,
          drift_gbp: 100,
          status: 'over',
        },
      ],
      out_of_band: ['equity'],
      rebalance_targets_match: matches,
    },
    cash: [],
    stale_evidence: [],
    review: {
      next_review: null,
      due: false,
      days_overdue: null,
      open_questions: [],
    },
    changes: {
      since: '',
      contributions_gbp: 0,
      withdrawals_gbp: 0,
      purchases_gbp: 0,
      sales_gbp: 0,
      big_movers: [],
    },
    triggers: [
      {
        trigger: 'Trigger A',
        verdict: 'cant_evaluate',
        reason: 'x',
        evidence: [],
      },
      {
        trigger: 'Trigger B',
        verdict: 'cant_evaluate',
        reason: 'x',
        evidence: [],
      },
      {
        trigger: 'Trigger C',
        verdict: 'not_fired',
        reason: 'ok',
        evidence: [],
      },
    ],
    prose: 'Equity is 10pp above its target.',
    prose_source: 'deterministic',
    disclaimer: 'd',
    ...over,
  }) as PlanBrief;

const show = async (b: PlanBrief) => {
  api.getLatestPlanBrief.mockResolvedValue(b);
  render(<PlanBriefCard owner="demo" />);
  await waitFor(() => expect(screen.getByText('Review triggers')).toBeTruthy());
};

describe('PlanBriefCard consistency with the live Drift table (#11889)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows a fresh brief measured on the same targets unfolded', async () => {
    await show(brief());
    expect(screen.queryByTestId('plan-brief-folded')).toBeNull();
    expect(screen.getByText(/above its target/)).toBeTruthy();
  });

  it('folds drift and prose behind a dated toggle when the brief is stale', async () => {
    await show(brief({ as_of: isoDaysAgo(9) }));
    const folded = screen.getByTestId(
      'plan-brief-folded'
    ) as HTMLDetailsElement;
    expect(folded.open).toBe(false);
    expect(folded.textContent).toContain(isoDaysAgo(9));
  });

  it('folds drift when the brief used different targets than the live table', async () => {
    await show(brief({}, false));
    expect(screen.getByTestId('plan-brief-folded')).toBeTruthy();
  });

  it('groups unassessable triggers into one note instead of a row each', async () => {
    await show(brief());
    expect(screen.queryByText("Can't evaluate")).toBeNull();
    const group = screen.getByTestId('plan-brief-unchecked');
    expect(group.textContent).toContain('2');
    expect(group.textContent).toContain('Trigger A');
  });
});

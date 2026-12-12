import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockSources = vi.hoisted(() => vi.fn());
const mockBots = vi.hoisted(() => vi.fn());
const mockQuality = vi.hoisted(() => vi.fn());

vi.mock('@/api', async () => {
  const actual = await vi.importActual<typeof import('@/api')>('@/api');
  return {
    ...actual,
    getDataSources: mockSources,
    getBots: mockBots,
    getDataQualityIssuesScan: mockQuality,
  };
});

import StatusRollup from '@/components/support/StatusRollup';
import {
  botsNeedingAttention,
  failingFeeds,
  issueCounts,
} from '@/components/support/rollup';

const bot = (over: Record<string, unknown>) => ({
  id: 'b',
  running: false,
  ...over,
});

describe('StatusRollup', () => {
  beforeEach(() => vi.clearAllMocks());

  it('summarises failing feeds, bots and data-quality issues with links', async () => {
    mockSources.mockResolvedValue({
      feeds: [
        { id: 'a', name: 'Fallback feed', state: 'failing' },
        { id: 'b', name: 'Good feed', state: 'ok' },
      ],
    });
    mockBots.mockResolvedValue([
      bot({
        id: 'x',
        last_run: { status: 'failed', started_at: '2026-01-01T00:00:00Z' },
      }),
    ]);
    mockQuality.mockResolvedValue({
      warming: false,
      data: {
        count: 2,
        issues: [{ severity: 'high' }, { severity: 'low' }],
      },
    });
    render(
      <MemoryRouter>
        <StatusRollup />
      </MemoryRouter>
    );
    expect(
      await screen.findByText('1 failing or stale: Fallback feed')
    ).toBeInTheDocument();
    expect(
      await screen.findByText('1 need attention: 1 failed, 0 stuck, 0 overdue')
    ).toBeInTheDocument();
    expect(
      await screen.findByText('Open issues: 1 high, 0 medium, 1 low, 0 other')
    ).toBeInTheDocument();
    const hrefs = screen
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(['/data-sources', '/bots', '/data-quality']);
  });

  it('reports an unavailable source instead of hiding it', async () => {
    mockSources.mockRejectedValue(new Error('403'));
    mockBots.mockResolvedValue([]);
    mockQuality.mockResolvedValue({
      warming: false,
      data: { count: 0, issues: [] },
    });
    render(
      <MemoryRouter>
        <StatusRollup />
      </MemoryRouter>
    );
    expect(await screen.findByText('Could not load: 403')).toBeInTheDocument();
  });

  it('flags a run still running past the stuck threshold', () => {
    const now = Date.parse('2026-01-01T03:00:00Z');
    const { stuck } = botsNeedingAttention(
      [
        bot({
          id: 'old',
          running: true,
          last_run: { status: 'running', started_at: '2026-01-01T00:00:00Z' },
        }),
        bot({
          id: 'new',
          running: true,
          last_run: { status: 'running', started_at: '2026-01-01T02:50:00Z' },
        }),
      ] as never,
      now
    );
    expect(stuck.map((b) => b.id)).toEqual(['old']);
  });
});

describe('rollup helpers', () => {
  it('counts a bot that is both failed and overdue once', () => {
    const r = botsNeedingAttention(
      [
        bot({
          id: 'a',
          overdue: true,
          last_run: { status: 'failed', started_at: '2026-01-01T00:00:00Z' },
        }),
        bot({ id: 'b', overdue: true }),
      ] as never,
      Date.now()
    );
    expect(r).toMatchObject({
      failed: [{ id: 'a' }],
      overdue: [{ id: 'a' }, { id: 'b' }],
      distinct: 2,
    });
  });

  it('flags a stuck run from the record even if running is false', () => {
    const r = botsNeedingAttention(
      [
        bot({
          id: 's',
          running: false,
          last_run: { status: 'running', started_at: '2026-01-01T00:00:00Z' },
        }),
      ] as never,
      Date.parse('2026-01-01T05:00:00Z')
    );
    expect(r.stuck).toHaveLength(1);
  });

  it('keeps unknown severities and only failing/stale feeds', () => {
    expect(
      issueCounts([{ severity: 'critical' }, { severity: 'low' }] as never)
    ).toEqual({
      high: 0,
      medium: 0,
      low: 1,
      other: 1,
    });
    const states = ['failing', 'stale', 'ok', 'disabled'].map((state) => ({
      state,
    }));
    expect(failingFeeds(states as never)).toHaveLength(2);
  });
});

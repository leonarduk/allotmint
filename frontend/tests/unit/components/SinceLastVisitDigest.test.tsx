import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import type { Account } from '@/types';

const mocks = vi.hoisted(() => ({
  getGroupMovers: vi.fn(),
  getAlerts: vi.fn(),
  getDividends: vi.fn(),
  recordLastVisit: vi.fn(),
  dismissLastVisit: vi.fn(),
}));

vi.mock('@/api', () => mocks);

import { SinceLastVisitDigest } from '@/components/SinceLastVisitDigest';
import { LAST_VISIT_KEY_PREFIX } from '@/lib/lastVisitStore';
import { publishPlanSinceVisit } from '@/lib/planVerdictFeed';
import { MENU_VIEW_STORAGE_KEY } from '@/lib/menuView';

const DAY = 24 * 60 * 60 * 1000;
const KEY = `${LAST_VISIT_KEY_PREFIX}family`;
const title = () => i18n.t('sinceLastVisit.title');
const NOT_STORED = { stored: false, previous: null, current: null };

const accounts: Account[] = [
  {
    owner: 'alice',
    account_type: 'isa',
    currency: 'GBP',
    value_estimate_gbp: 1000,
    holdings: [{ ticker: 'VOD.L', name: 'Vodafone' } as Account['holdings'][number]],
  },
];

const storeLocalVisit = (current: number) =>
  window.localStorage.setItem(KEY, JSON.stringify({ previous: null, current }));

describe('SinceLastVisitDigest', () => {
  beforeEach(() => {
    window.localStorage.clear();
    // No signed-in user by default: visits stay in this browser's localStorage.
    mocks.recordLastVisit.mockResolvedValue(NOT_STORED);
    mocks.dismissLastVisit.mockResolvedValue(NOT_STORED);
    mocks.getGroupMovers.mockResolvedValue({
      gainers: [{ ticker: 'VOD.L', name: 'Vodafone', change_pct: 4.5 }],
      losers: [],
    });
    mocks.getAlerts.mockResolvedValue([
      {
        ticker: 'VOD.L',
        change_pct: 4.5,
        message: 'VOD.L crossed your threshold',
        timestamp: new Date().toISOString(),
      },
    ]);
    mocks.getDividends.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.clearAllMocks();
    publishPlanSinceVisit(null);
  });

  describe('without a signed-in user (localStorage)', () => {
    it('renders nothing on a first visit and records it', async () => {
      const { container } = render(<SinceLastVisitDigest slug="family" accounts={accounts} />);
      await waitFor(() => expect(window.localStorage.getItem(KEY)).not.toBeNull());
      expect(container).toBeEmptyDOMElement();
      expect(JSON.parse(window.localStorage.getItem(KEY) ?? '{}').previous).toBeNull();
      expect(mocks.getGroupMovers).not.toHaveBeenCalled();
    });

    it('does not fetch until the portfolio has loaded', async () => {
      storeLocalVisit(Date.now() - 3 * DAY);
      render(<SinceLastVisitDigest slug="family" accounts={null} />);
      await waitFor(() => expect(mocks.recordLastVisit).toHaveBeenCalled());
      expect(mocks.getGroupMovers).not.toHaveBeenCalled();
    });

    it('summarises changes since the previous visit and can be dismissed', async () => {
      storeLocalVisit(Date.now() - 3 * DAY);
      render(<SinceLastVisitDigest slug="family" accounts={accounts} />);

      const card = await screen.findByRole('region', { name: title() });
      expect(mocks.getGroupMovers).toHaveBeenCalledWith('family', 7, 10);
      expect(card).toHaveTextContent('VOD.L crossed your threshold');
      expect(card).toHaveTextContent('VOD.L +4.50%');
      expect(card).toHaveTextContent(i18n.t('sinceLastVisit.noDividends'));

      await userEvent.click(screen.getByRole('button', { name: i18n.t('sinceLastVisit.dismiss') }));
      expect(screen.queryByRole('region', { name: title() })).not.toBeInTheDocument();
    });

    it('treats dismissing as seen, so a reload does not bring the same delta back', async () => {
      storeLocalVisit(Date.now() - 3 * DAY);
      const first = render(<SinceLastVisitDigest slug="family" accounts={accounts} />);
      await screen.findByRole('region', { name: title() });

      const before = Date.now();
      await userEvent.click(screen.getByRole('button', { name: i18n.t('sinceLastVisit.dismiss') }));
      expect(mocks.dismissLastVisit).not.toHaveBeenCalled();
      const stored = JSON.parse(window.localStorage.getItem(KEY) ?? '{}');
      expect(stored.previous).toBeNull();
      expect(stored.current).toBeGreaterThanOrEqual(before);
      first.unmount();
      vi.clearAllMocks();
      mocks.recordLastVisit.mockResolvedValue(NOT_STORED);

      const { container } = render(<SinceLastVisitDigest slug="family" accounts={accounts} />);
      await waitFor(() => expect(mocks.recordLastVisit).toHaveBeenCalled());
      expect(container).toBeEmptyDOMElement();
      expect(mocks.getGroupMovers).not.toHaveBeenCalled();
    });

    it('shows no alerts when the group has no holdings loaded', async () => {
      storeLocalVisit(Date.now() - 3 * DAY);
      mocks.getGroupMovers.mockResolvedValue({ gainers: [], losers: [] });
      render(
        <SinceLastVisitDigest slug="family" accounts={[{ ...accounts[0], holdings: [] }]} />
      );

      const card = await screen.findByRole('region', { name: title() });
      expect(card).not.toHaveTextContent('VOD.L crossed your threshold');
      expect(card).toHaveTextContent(i18n.t('sinceLastVisit.nothingChanged', { days: 7 }));
    });

    const planFirst = (card: HTMLElement) => {
      const heading = card.querySelector('h2');
      expect(heading?.nextElementSibling).toBe(
        screen.getByTestId('since-last-visit-plan')
      );
    };

    const renderCard = async () => {
      storeLocalVisit(Date.now() - 3 * DAY);
      render(<SinceLastVisitDigest slug="family" accounts={accounts} />);
      return screen.findByRole('region', { name: title() });
    };

    it('puts the retirement plan first once the plan status has it (#12188)', async () => {
      const card = await renderCard();
      // The plan runs in the background, so the card shows without it first.
      expect(screen.queryByTestId('since-last-visit-plan')).not.toBeInTheDocument();

      const previous = { run_out_year: 2061, end_year: 2065, lowest_money_gbp: 0 };
      const current = { run_out_year: null, end_year: 2065, lowest_money_gbp: 3_500 };
      act(() =>
        publishPlanSinceVisit({
          current,
          change: {
            since: '2026-11-01',
            previous,
            current,
            change_gbp: 3_500,
            parts_gbp: { time: 0, ledger: 1_000, markets: 3_000, spending: -500, assumptions: 0 },
          },
          cleared: 2,
          settingsChanged: true,
        })
      );
      planFirst(card);
      const line = screen.getByTestId('since-last-visit-plan');
      expect(line).toHaveTextContent('the money lasts to 2065, with £3,500 that can be drawn');
      expect(line).toHaveTextContent('the savings run out in 2061');
      expect(line).toHaveTextContent(
        'changed by +£3,500: contributions and withdrawals +£1,000, markets +£3,000, spending changes -£500.'
      );
      expect(screen.getByTestId('since-last-visit-checks')).toHaveTextContent(
        '2 plan status checks have cleared since then. Plan settings changed since then.'
      );
    });

    it('says when the retirement plan verdict is unchanged (#12079)', async () => {
      const card = await renderCard();
      const same = { run_out_year: null, end_year: 2065, lowest_money_gbp: 1_100 };
      act(() =>
        publishPlanSinceVisit({
          current: same,
          change: {
            since: '2026-11-01',
            previous: same,
            current: same,
            change_gbp: 0,
            parts_gbp: { time: 0, ledger: 0, markets: 0, spending: 0, assumptions: 0 },
          },
          cleared: 1,
          settingsChanged: false,
        })
      );
      planFirst(card);
      const line = screen.getByTestId('since-last-visit-plan');
      expect(line).toHaveTextContent(/^Retirement plan unchanged since /);
      expect(line).toHaveTextContent('the money lasts to 2065, with £1,100 that can be drawn');
      expect(line).not.toHaveTextContent('changed by');
      expect(screen.getByTestId('since-last-visit-checks')).toHaveTextContent(
        '1 plan status check has cleared since then. Plan settings are unchanged since then.'
      );
    });

    it('states the plan without comparing when there is no earlier verdict', async () => {
      const card = await renderCard();
      act(() =>
        publishPlanSinceVisit({
          current: { run_out_year: null, end_year: 2065, lowest_money_gbp: 1_100 },
          change: null,
          cleared: null,
          settingsChanged: null,
        })
      );
      planFirst(card);
      expect(screen.getByTestId('since-last-visit-plan')).toHaveTextContent(
        'There is no earlier check to compare it with.'
      );
      expect(screen.queryByTestId('since-last-visit-checks')).not.toBeInTheDocument();
    });

    it('leaves out movers and dividends in the simple view (#12188)', async () => {
      window.localStorage.setItem(MENU_VIEW_STORAGE_KEY, 'simple');
      const card = await renderCard();
      expect(card).toHaveTextContent('VOD.L crossed your threshold');
      expect(card).not.toHaveTextContent('VOD.L +4.50%');
      expect(card).not.toHaveTextContent(i18n.t('sinceLastVisit.noDividends'));
      expect(mocks.getGroupMovers).not.toHaveBeenCalled();
      expect(mocks.getDividends).not.toHaveBeenCalled();
    });

    it('explains an empty digest instead of rendering blank', async () => {
      storeLocalVisit(Date.now() - 3 * DAY);
      mocks.getGroupMovers.mockResolvedValue({ gainers: [], losers: [] });
      mocks.getAlerts.mockResolvedValue([]);
      render(<SinceLastVisitDigest slug="family" accounts={accounts} />);

      const card = await screen.findByRole('region', { name: title() });
      expect(card).toHaveTextContent(i18n.t('sinceLastVisit.nothingChanged', { days: 7 }));
    });

    it('labels movers with their own window rather than the visit date', async () => {
      const lastVisit = Date.now() - 2 * DAY;
      storeLocalVisit(lastVisit);
      render(<SinceLastVisitDigest slug="family" accounts={accounts} />);

      const card = await screen.findByRole('region', { name: title() });
      expect(mocks.getGroupMovers).toHaveBeenCalledWith('family', 7, 10);
      const moversLine = screen.getByText(/VOD\.L \+4\.50%/);
      expect(moversLine).toHaveTextContent('last 7 days');
      expect(moversLine).not.toHaveTextContent(new Date(lastVisit).toLocaleString());
      expect(moversLine).not.toHaveTextContent(/since/i);
      // The header names the visit without claiming every section starts there.
      expect(card).toHaveTextContent(
        i18n.t('sinceLastVisit.since', { date: new Date(lastVisit).toLocaleString() })
      );
      expect(card).not.toHaveTextContent(/changes since/i);
    });

    it('states the movers window when no holding moved much', async () => {
      storeLocalVisit(Date.now() - 3 * DAY);
      mocks.getGroupMovers.mockResolvedValue({ gainers: [], losers: [] });
      render(<SinceLastVisitDigest slug="family" accounts={accounts} />);

      await screen.findByRole('region', { name: title() });
      const line = screen.getByText(i18n.t('sinceLastVisit.noMovers', { days: 7 }));
      expect(line).toHaveTextContent('last 7 days');
    });

    it('says when a source failed rather than hiding it', async () => {
      storeLocalVisit(Date.now() - 3 * DAY);
      mocks.getGroupMovers.mockRejectedValue(new Error('down'));
      mocks.getAlerts.mockResolvedValue([]);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      render(<SinceLastVisitDigest slug="family" accounts={accounts} />);

      const card = await screen.findByRole('region', { name: title() });
      expect(card).toHaveTextContent(i18n.t('sinceLastVisit.moversUnavailable'));
      expect(card).toHaveTextContent(i18n.t('sinceLastVisit.noAlerts'));
      await waitFor(() => expect(warn).toHaveBeenCalled());
      warn.mockRestore();
    });
  });

  describe('with a signed-in user (server)', () => {
    const serverVisit = (previous: number | null) => ({
      stored: true,
      previous: previous === null ? null : new Date(previous).toISOString(),
      current: new Date().toISOString(),
    });

    it('compares against the visit the server returns and ignores localStorage', async () => {
      mocks.recordLastVisit.mockResolvedValue(serverVisit(Date.now() - 20 * DAY));
      render(<SinceLastVisitDigest slug="family" accounts={accounts} />);

      await screen.findByRole('region', { name: title() });
      expect(mocks.recordLastVisit).toHaveBeenCalledWith('family', undefined);
      // 20 days since the server's visit picks the 30-day movers window.
      expect(mocks.getGroupMovers).toHaveBeenCalledWith('family', 30, 10);
      expect(window.localStorage.getItem(KEY)).toBeNull();
    });

    it('seeds the server from the old localStorage record, then clears it', async () => {
      const old = Date.now() - 3 * DAY;
      storeLocalVisit(old);
      mocks.recordLastVisit.mockResolvedValue(serverVisit(old));
      render(<SinceLastVisitDigest slug="family" accounts={accounts} />);

      await screen.findByRole('region', { name: title() });
      expect(mocks.recordLastVisit).toHaveBeenCalledWith('family', {
        previous: null,
        current: new Date(old).toISOString(),
      });
      expect(window.localStorage.getItem(KEY)).toBeNull();
    });

    it('renders nothing on a first visit', async () => {
      mocks.recordLastVisit.mockResolvedValue(serverVisit(null));
      const { container } = render(<SinceLastVisitDigest slug="family" accounts={accounts} />);
      await waitFor(() => expect(mocks.recordLastVisit).toHaveBeenCalled());
      await Promise.resolve();
      expect(container).toBeEmptyDOMElement();
      expect(mocks.getGroupMovers).not.toHaveBeenCalled();
    });

    it('records a dismissal on the server, not in localStorage', async () => {
      mocks.recordLastVisit.mockResolvedValue(serverVisit(Date.now() - 3 * DAY));
      mocks.dismissLastVisit.mockResolvedValue(serverVisit(null));
      render(<SinceLastVisitDigest slug="family" accounts={accounts} />);
      await screen.findByRole('region', { name: title() });

      await userEvent.click(screen.getByRole('button', { name: i18n.t('sinceLastVisit.dismiss') }));
      expect(mocks.dismissLastVisit).toHaveBeenCalledWith('family');
      expect(screen.queryByRole('region', { name: title() })).not.toBeInTheDocument();
      expect(window.localStorage.getItem(KEY)).toBeNull();
    });

    it("falls back to this browser's record when the API is unavailable", async () => {
      storeLocalVisit(Date.now() - 3 * DAY);
      mocks.recordLastVisit.mockRejectedValue(new Error('503'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      render(<SinceLastVisitDigest slug="family" accounts={accounts} />);

      await screen.findByRole('region', { name: title() });
      expect(mocks.getGroupMovers).toHaveBeenCalledWith('family', 7, 10);
      expect(JSON.parse(window.localStorage.getItem(KEY) ?? '{}').previous).not.toBeNull();
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });
  });
});

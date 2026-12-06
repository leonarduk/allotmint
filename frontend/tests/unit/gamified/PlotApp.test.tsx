import {
  render,
  screen,
  waitFor,
  fireEvent,
  within,
} from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Portfolio } from '@/types';
import { seasonFromCalendar } from '@/gamified/seasonModel';

const portfolio: Portfolio = {
  owner: 'steve',
  as_of: '2026-08-24',
  trades_this_month: 2,
  trades_remaining: 8,
  total_value_estimate_gbp: 10_000,
  accounts: [
    {
      account_type: 'stocks-isa',
      currency: 'GBP',
      owner: 'steve',
      value_estimate_gbp: 10_000,
      holdings: [
        {
          ticker: 'VUSA.L',
          name: 'Vanguard S&P 500',
          units: 40,
          market_value_gbp: 7_000,
          effective_cost_basis_gbp: 4_000,
          gain_gbp: 3_000,
          gain_pct: 75,
          day_change_gbp: 70,
          sector: 'Financials',
          region: 'US',
          instrument_type: 'ETF',
          days_held: 500,
          sell_eligible: true,
          last_price_date: '2026-08-24',
          // `is_stale` deliberately omitted (#7186): the backend doesn't
          // always send it, and that must read as "unknown" freshness, not
          // silently "fresh" — see the SUNLIGHT assertion below.
        },
        {
          ticker: 'WILT.L',
          name: 'Wilting Ltd',
          units: 5,
          market_value_gbp: 3_000,
          effective_cost_basis_gbp: 5_000,
          gain_gbp: -2_000,
          gain_pct: -40,
          day_change_gbp: -30,
          sector: 'Energy',
          region: 'UK',
          instrument_type: 'Equity',
          days_held: 4,
          sell_eligible: false,
          days_until_eligible: 26,
          next_eligible_sell_date: '2026-09-19',
          // Explicit `is_stale: false`: this one *is* backend-confirmed
          // fresh, so the fixture has one of each freshness state.
          is_stale: false,
        },
      ],
    },
  ],
};

const trailPayload = {
  tasks: [
    {
      id: 'water-beds',
      title: 'Review this week’s movers',
      type: 'daily',
      commentary: 'Two holdings moved more than 5%.',
      completed: false,
    },
    {
      id: 'set-alerts',
      title: 'Set an alert threshold',
      type: 'once',
      commentary: '',
      completed: true,
    },
  ],
  xp: 150,
  streak: 3,
  daily_totals: {
    '2026-08-22': { completed: 2, total: 2 },
    '2026-08-23': { completed: 2, total: 2 },
    '2026-08-24': { completed: 1, total: 2 },
  },
  today: '2026-08-24',
};

const { mocks } = vi.hoisted(() => ({
  mocks: {
    getOwners: vi.fn(),
    getGroups: vi.fn(),
    getPortfolio: vi.fn(),
    getAllowances: vi.fn(),
    getTrailTasks: vi.fn(),
    getQuests: vi.fn(),
    completeTrailTask: vi.fn(),
    completeQuest: vi.fn(),
    getQuotes: vi.fn(),
  },
}));

vi.mock('@/api', () => mocks);

// Imported after the mock so the module graph picks up the stubbed api.
const { default: PlotApp } = await import('@/gamified/PlotApp');

function renderPlot(path = '/plot') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/plot/*" element={<PlotApp />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  mocks.getOwners.mockResolvedValue([
    { owner: 'steve', accounts: ['stocks-isa'] },
  ]);
  // PlotDataContext fetches groups alongside owners (#7189) to filter the
  // grower picker. Empty by default so pickerOwners falls back to the full
  // owners list, matching pre-#7189 test expectations unless a test
  // overrides it — and so an unmocked getGroups can never leak a real
  // network call into these tests.
  mocks.getGroups.mockResolvedValue([]);
  mocks.getPortfolio.mockResolvedValue(portfolio);
  mocks.getAllowances.mockResolvedValue({
    owner: 'steve',
    // The backend's own "YYYY-YYYY" form (see current_tax_year).
    tax_year: '2026-2027',
    allowances: { isa: { used: 5_000, limit: 20_000, remaining: 15_000 } },
  });
  mocks.getTrailTasks.mockResolvedValue(trailPayload);
  mocks.getQuotes.mockResolvedValue([]);
});

describe('Plot mode hub', () => {
  it('renders the HUD from real portfolio and XP figures', async () => {
    renderPlot();

    // 150 XP sits exactly on level 3 of the 25 * L * (L - 1) curve, so the
    // label is also proof the Trail XP reached the HUD.
    expect(await screen.findByText('Level 3 · 0/150 XP')).toBeInTheDocument();
    // Scoped to the heading: "The Plot" is also the first rail link's label.
    expect(
      screen.getByRole('heading', { name: /The Plot/ })
    ).toBeInTheDocument();
    // Scoped to the HUD: the same figures also appear on the bed cards below.
    const hud = screen.getByRole('banner');
    expect(within(hud).getByText('£10.0k')).toBeInTheDocument();
    expect(within(hud).getByText('£1.0k')).toBeInTheDocument();
    // Level, rank, XP and streak come from the unscoped `/trail`, so they sit
    // in a "Your progress" group rather than under the plot heading (#7191).
    const progress = within(hud).getByRole('group', { name: 'Your progress' });
    expect(within(progress).getByText('Seedling Sower')).toBeInTheDocument();
    expect(
      within(progress).getByText('Level 3 · 0/150 XP')
    ).toBeInTheDocument();
    expect(
      within(hud).getByRole('heading', { name: 'The Plot' })
    ).not.toHaveTextContent('Seedling Sower');
    // Trail streak of 3 renders its own HUD chip (matched by title, since the
    // bare "3" also appears in the level badge).
    expect(
      within(progress).getByTitle('Consecutive days of chores done')
    ).toHaveTextContent('3');
  });

  it('explains the XP meter with an info tip linking to the glossary (#7068)', async () => {
    renderPlot();

    const hud = await screen.findByRole('banner');
    const progress = await within(hud).findByRole('group', {
      name: 'Your progress',
    });
    const tip = within(progress).getByRole('button', {
      name: 'What does Grower level mean?',
    });
    expect(tip).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(tip);

    expect(tip).toHaveAttribute('aria-expanded', 'true');
    const popover = document.getElementById(
      tip.getAttribute('aria-controls') ?? ''
    );
    expect(popover).toHaveTextContent(
      'XP comes from completing your daily chores'
    );
    expect(
      within(popover as HTMLElement).getByRole('link', { name: 'Learn more' })
    ).toHaveAttribute('href', '/metrics-explained#grower-level');
  });

  it('defines the grower rank with a glossary tip on the hub (#11401)', async () => {
    renderPlot();

    const hud = await screen.findByRole('banner');
    const progress = await within(hud).findByRole('group', {
      name: 'Your progress',
    });
    const tip = within(progress).getByRole('button', {
      name: /^What does (Seedling Sower|Weekend Grower|Seasoned Digger|Plotholder|Master Grower|Head Gardener) mean\?$/,
    });

    fireEvent.click(tip);

    const popover = document.getElementById(
      tip.getAttribute('aria-controls') ?? ''
    );
    expect(popover).toHaveTextContent('A title for your grower level');
    expect(
      within(popover as HTMLElement).getByRole('link', { name: 'Learn more' })
    ).toHaveAttribute('href', '/metrics-explained#grower-rank');
  });

  it('puts the best crop on the stage and flags the genuinely troubled one', async () => {
    renderPlot();

    const stage = await screen.findByRole('region', { name: 'Featured crops' });
    expect(stage).toHaveTextContent('VUSA.L');
    expect(stage).toHaveTextContent('Star grower');
    expect(stage).toHaveTextContent('WILT.L');
    expect(stage).toHaveTextContent('Needs attention');
    // WILT.L is both down 40% and sell_eligible: false — the compliance
    // block is the more actionable problem, so that is the reason stated.
    expect(stage).toHaveTextContent('not sellable yet');
  });

  it('shows a healthy-plot state instead of nominating a worst crop when nothing is wrong', async () => {
    const healthy: Portfolio = {
      owner: 'steve',
      as_of: '2026-08-24',
      trades_this_month: 2,
      trades_remaining: 8,
      total_value_estimate_gbp: 10_000,
      accounts: [
        {
          account_type: 'stocks-isa',
          currency: 'GBP',
          owner: 'steve',
          value_estimate_gbp: 10_000,
          holdings: [
            {
              ticker: 'UP.L',
              name: 'Up Plc',
              units: 10,
              market_value_gbp: 5_000,
              gain_pct: 20,
              sell_eligible: true,
              is_stale: false,
            },
            {
              ticker: 'ALSO.L',
              name: 'Also Up Plc',
              units: 10,
              market_value_gbp: 5_000,
              gain_pct: 5,
              sell_eligible: true,
              is_stale: false,
            },
          ],
        },
      ],
    };
    mocks.getPortfolio.mockResolvedValue(healthy);

    renderPlot();

    const stage = await screen.findByRole('region', { name: 'Featured crops' });
    expect(stage).toHaveTextContent('UP.L');
    expect(stage).toHaveTextContent('Star grower');
    // The least-up crop is not a problem, so it is not nominated.
    expect(stage).not.toHaveTextContent('Needs attention');
    expect(stage).toHaveTextContent('Nothing needs attention');
  });

  it('flags stale portfolio prices instead of the healthy-plot state when no crop is troubled (#8313)', async () => {
    // Every crop is fine, but the whole plot was priced 16 days before the
    // Trail's "today" — the gains on the stage can't be trusted.
    const staleHealthy: Portfolio = {
      owner: 'steve',
      as_of: '2026-08-08',
      trades_this_month: 2,
      trades_remaining: 8,
      total_value_estimate_gbp: 10_000,
      accounts: [
        {
          account_type: 'stocks-isa',
          currency: 'GBP',
          owner: 'steve',
          value_estimate_gbp: 10_000,
          holdings: [
            {
              ticker: 'UP.L',
              name: 'Up Plc',
              units: 10,
              market_value_gbp: 10_000,
              gain_pct: 20,
              sell_eligible: true,
              is_stale: false,
            },
          ],
        },
      ],
    };
    mocks.getPortfolio.mockResolvedValue(staleHealthy);

    renderPlot();

    const stage = await screen.findByRole('region', { name: 'Featured crops' });
    expect(
      await within(stage).findByText('Prices are 16 days old')
    ).toHaveAttribute('role', 'status');
    expect(stage).not.toHaveTextContent('Nothing needs attention');
    expect(stage).not.toHaveTextContent('Needs attention');
  });

  it('shows stale portfolio prices alongside a troubled crop, not instead of it (#8313)', async () => {
    mocks.getPortfolio.mockResolvedValue({ ...portfolio, as_of: '2026-08-08' });

    renderPlot();

    const stage = await screen.findByRole('region', { name: 'Featured crops' });
    expect(
      await within(stage).findByText('Prices are 16 days old')
    ).toBeInTheDocument();
    expect(stage).toHaveTextContent('Needs attention');
    expect(stage).toHaveTextContent('not sellable yet');
  });

  it('states the loss amount when a sellable crop is genuinely down', async () => {
    const downOnly: Portfolio = {
      owner: 'steve',
      as_of: '2026-08-24',
      trades_this_month: 2,
      trades_remaining: 8,
      total_value_estimate_gbp: 10_000,
      accounts: [
        {
          account_type: 'stocks-isa',
          currency: 'GBP',
          owner: 'steve',
          value_estimate_gbp: 10_000,
          holdings: [
            {
              ticker: 'GOOD.L',
              name: 'Good Plc',
              units: 10,
              market_value_gbp: 5_000,
              gain_pct: 30,
              sell_eligible: true,
              is_stale: false,
            },
            {
              ticker: 'BAD.L',
              name: 'Bad Plc',
              units: 10,
              market_value_gbp: 5_000,
              gain_pct: -9.5,
              sell_eligible: true,
              is_stale: false,
            },
          ],
        },
      ],
    };
    mocks.getPortfolio.mockResolvedValue(downOnly);

    renderPlot();

    const stage = await screen.findByRole('region', { name: 'Featured crops' });
    expect(stage).toHaveTextContent('BAD.L');
    expect(stage).toHaveTextContent('Needs attention');
    expect(stage).toHaveTextContent('down 9.5%');
  });

  it('flags a crop whose price the backend marks stale, even when it is up (#8314)', async () => {
    const staleUp: Portfolio = {
      owner: 'steve',
      as_of: '2026-08-24',
      trades_this_month: 2,
      trades_remaining: 8,
      total_value_estimate_gbp: 10_000,
      accounts: [
        {
          account_type: 'stocks-isa',
          currency: 'GBP',
          owner: 'steve',
          value_estimate_gbp: 10_000,
          holdings: [
            {
              ticker: 'GOOD.L',
              name: 'Good Plc',
              units: 10,
              market_value_gbp: 5_000,
              gain_pct: 30,
              sell_eligible: true,
              is_stale: false,
            },
            {
              // Up and sellable: only the stale flag from the payload can
              // put it on the stage, so this pins is_stale -> Crop.freshness.
              ticker: 'OLD.L',
              name: 'Old Price Plc',
              units: 10,
              market_value_gbp: 5_000,
              gain_pct: 3,
              sell_eligible: true,
              is_stale: true,
            },
          ],
        },
      ],
    };
    mocks.getPortfolio.mockResolvedValue(staleUp);

    renderPlot();

    const stage = await screen.findByRole('region', { name: 'Featured crops' });
    expect(stage).toHaveTextContent('OLD.L');
    expect(stage).toHaveTextContent('Needs attention');
    expect(stage).toHaveTextContent('price is stale');
    expect(stage).not.toHaveTextContent('Nothing needs attention');
  });

  it('shows resource meters backed by trades, allowances and price freshness', async () => {
    renderPlot();

    expect(
      await screen.findByText('8 of 10 trades left this month')
    ).toBeInTheDocument();
    expect(
      screen.getByText('£15.0k of tax allowance headroom left')
    ).toBeInTheDocument();
    // VUSA.L sends no is_stale flag at all (unknown) and WILT.L is
    // backend-confirmed fresh — the caption must count them separately
    // rather than defaulting the unflagged one to "fresh" (#7186).
    expect(
      screen.getByText('1 fresh, 1 unknown of 2 crops')
    ).toBeInTheDocument();
  });

  it('shows cash as ready-to-sow resource on the hub, not as a crop (#7201)', async () => {
    const [isa] = portfolio.accounts;
    mocks.getPortfolio.mockResolvedValue({
      ...portfolio,
      total_value_estimate_gbp: 14_000,
      accounts: [
        {
          ...isa,
          value_estimate_gbp: 14_000,
          holdings: [
            ...isa.holdings,
            {
              ticker: 'CASH.GBP',
              name: 'Cash (GBP)',
              units: 4_000,
              market_value_gbp: 4_000,
              sector: '',
              instrument_type: 'Cash',
              is_stale: null,
            },
          ],
        },
      ],
    });
    renderPlot();

    expect(
      await screen.findByText('£4.0k cash ready to sow')
    ).toBeInTheDocument();
    // Cash still counts toward the plot value in the HUD...
    expect(
      within(screen.getByRole('banner')).getByText('£14.0k')
    ).toBeInTheDocument();
    // ...but not toward SUNLIGHT, the bed's crop count or the crop cards.
    expect(
      screen.getByText('1 fresh, 1 unknown of 2 crops')
    ).toBeInTheDocument();
    expect(screen.getByText(/^2 crops/)).toBeInTheDocument();
    expect(screen.queryByText('CASH.GBP')).toBeNull();
  });

  it('shows each instrument once in "Biggest crops", with its bed count (#7212)', async () => {
    const [isa] = portfolio.accounts;
    const [vusa] = isa.holdings;
    mocks.getPortfolio.mockResolvedValue({
      ...portfolio,
      total_value_estimate_gbp: 12_000,
      accounts: [
        isa,
        {
          ...isa,
          account_type: 'sipp',
          value_estimate_gbp: 2_000,
          holdings: [{ ...vusa, units: 10, market_value_gbp: 2_000 }],
        },
      ],
    });
    renderPlot();

    const heading = await screen.findByRole('heading', {
      name: 'Biggest crops',
    });
    const panel = heading.closest('section') as HTMLElement;
    // VUSA.L sits in both beds but gets one card, valued at the sum.
    expect(within(panel).getAllByText('VUSA.L')).toHaveLength(1);
    expect(within(panel).getByText('in 2 beds')).toBeInTheDocument();
    expect(within(panel).getByText('£9.0k')).toBeInTheDocument();
    expect(within(panel).getByText('WILT.L')).toBeInTheDocument();
  });

  it('omits the FEED meter rather than showing an empty one when the allowances fetch fails (#7195)', async () => {
    mocks.getAllowances.mockRejectedValue(
      Object.assign(new Error('HTTP 402 - Payment Required'), { status: 402 })
    );
    renderPlot();

    // The other meters still render once the plot has loaded.
    expect(
      await screen.findByText('8 of 10 trades left this month')
    ).toBeInTheDocument();
    expect(screen.queryByText('£0.00 / £0.00')).toBeNull();
    expect(
      screen.queryByText('No allowance data for this grower yet')
    ).toBeNull();
    expect(
      screen.queryByText(/of tax allowance headroom left/)
    ).toBeNull();
  });

  it('names one real next job with a link that goes somewhere (#7209)', async () => {
    renderPlot();

    const panel = await screen.findByRole('region', {
      name: 'Next job on the plot',
    });
    expect(
      within(panel).getByText('1 chore still open today')
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole('link', { name: 'Go to chores' })
    ).toHaveAttribute('href', '/plot/chores');
  });

  it('gives each bed its gain and a one-line wrapper explanation (#7209)', async () => {
    renderPlot();

    const bed = await screen.findByRole('link', {
      name: /Show Stocks Isa crops/i,
    });
    // VUSA.L +£3,000 and WILT.L -£2,000 on £9,000 cost.
    expect(within(bed).getByText('£1.0k (+11.1%) since bought')).toBeInTheDocument();
    expect(
      within(bed).getByText(/An ISA: growth and income inside it are free of UK tax/)
    ).toBeInTheDocument();
  });

  it('welcomes a first-time visitor with what the words mean, and stays dismissed (#7210)', async () => {
    const { unmount } = renderPlot();

    const welcome = await screen.findByRole('region', {
      name: 'New to the plot?',
    });
    expect(
      within(welcome).getByText(/Each holding is a crop/)
    ).toBeInTheDocument();
    expect(
      within(welcome).getByRole('link', { name: 'Read the Plot guide' })
    ).toHaveAttribute('href', '/metrics-explained#plot-guide');
    // Inline, not a modal: the scoreboard is still there behind it.
    expect(
      screen.getByRole('region', { name: 'Next job on the plot' })
    ).toBeInTheDocument();

    fireEvent.click(within(welcome).getByRole('button', { name: 'Got it' }));
    expect(screen.queryByRole('region', { name: 'New to the plot?' })).toBeNull();

    unmount();
    renderPlot();
    expect(
      await screen.findByRole('region', { name: 'Next job on the plot' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'New to the plot?' })).toBeNull();
  });

  it('links the Plot guide from the rail (#7210)', async () => {
    renderPlot();

    const rail = await screen.findByRole('navigation', { name: 'Plot sections' });
    expect(
      within(rail).getByRole('link', { name: /Guide/ })
    ).toHaveAttribute('href', '/metrics-explained#plot-guide');
  });

  it('offers an escape hatch back to the classic UI for the same owner', async () => {
    renderPlot();

    const link = await screen.findByRole('link', { name: /classic view/i });
    expect(link).toHaveAttribute('href', '/?owner=steve');
  });

  it('surfaces a retry when the portfolio cannot be loaded', async () => {
    mocks.getPortfolio.mockRejectedValue(new Error('backend down'));
    renderPlot();

    expect(await screen.findByRole('alert')).toHaveTextContent('backend down');
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    await waitFor(() => expect(mocks.getPortfolio).toHaveBeenCalledTimes(2));
  });
});

describe('Plot mode crop roster', () => {
  it('lists every crop and filters by bed', async () => {
    renderPlot('/plot/crops');

    expect(
      await screen.findByRole('heading', { name: /Crop roster \(2\/2\)/ })
    ).toBeInTheDocument();
    expect(screen.getByText('VUSA.L')).toBeInTheDocument();
    expect(screen.getByText('WILT.L')).toBeInTheDocument();
    // Position size reads as a share of plot, not a star rating (#7197):
    // ★ on the roster belongs to the favourite toggle alone.
    expect(screen.getByText('70% of plot')).toBeInTheDocument();
    expect(screen.getByText('30% of plot')).toBeInTheDocument();
    expect(screen.queryByLabelText(/of 7 stars/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /all beds/i }));
    expect(screen.getByRole('button', { name: /all beds/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('re-sorts the roster when a sort chip is pressed', async () => {
    renderPlot('/plot/crops');

    const gainChip = await screen.findByRole('button', { name: 'Gain' });
    fireEvent.click(gainChip);
    expect(gainChip).toHaveAttribute('aria-pressed', 'true');

    const tickers = screen
      .getAllByText(/^(VUSA\.L|WILT\.L)$/)
      .map((node) => node.textContent);
    expect(tickers[0]).toBe('VUSA.L');
  });
});

describe('Plot mode crop detail', () => {
  it('shows the holding ledger and its garden traits', async () => {
    renderPlot('/plot/crops/VUSA.L');

    expect(
      await screen.findByRole('heading', { name: /VUSA\.L — Vanguard S&P 500/ })
    ).toBeInTheDocument();
    expect(screen.getByText('Financials')).toBeInTheDocument();
    expect(screen.getByText('Cost basis')).toBeInTheDocument();
    expect(screen.getByText('£4.0k')).toBeInTheDocument();
    expect(
      screen.getByText(/Held 500 days · can be sold/)
    ).toBeInTheDocument();
    // Root depth is position size (#7197): a share-of-plot bar with its
    // figure spelled out, not a "Lv 7/7" score that reads as quality.
    expect(screen.getByText('70.0% of total plot value')).toBeInTheDocument();
    expect(screen.queryByText('Lv 7/7')).toBeNull();
    // #7200: 500 days held is "Flowering", and Hardiness reads the same
    // ladder (3/5) instead of a contradictory "5/5"; +75% is the separate
    // condition axis, "Thriving" (4/4).
    expect(screen.getAllByText('Flowering').length).toBeGreaterThan(0);
    expect(screen.getByText(/^Time held/)).toHaveTextContent(
      'Time held Lv 3/5'
    );
    expect(screen.getAllByText('Thriving').length).toBeGreaterThan(0);
    expect(screen.getByText(/^Condition/)).toHaveTextContent(
      'Condition Lv 4/4'
    );
    // The portrait's size indicator is a "% of plot" chip, never stars.
    expect(screen.getByText('70% of plot')).toBeInTheDocument();
    expect(screen.queryByLabelText(/of 7 stars/)).toBeNull();
  });

  it('uses plain words for its traits, each with a glossary tip (#7210)', async () => {
    renderPlot('/plot/crops/VUSA.L');

    for (const term of ["Today's move", 'Share of plot', 'Time held']) {
      const tip = await screen.findByRole('button', {
        name: `What does ${term} mean?`,
      });
      expect(tip).toBeInTheDocument();
    }
    expect(screen.queryByText(/Root depth|Hardiness|Vigour/)).toBeNull();
  });

  it('explains the instrument type, sector and region in plain English (#7209)', async () => {
    renderPlot('/plot/crops/VUSA.L');

    expect(
      await screen.findByRole('heading', { name: 'What is this?' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/An exchange-traded fund \(ETF\): one holding that owns a basket/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Sector: Financials, the part of the economy/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Region: US, where it is based or mainly invests/)
    ).toBeInTheDocument();
  });

  it('falls back to the Condition trait when there is no yield on record (#7019)', async () => {
    renderPlot('/plot/crops/VUSA.L');

    expect(await screen.findByText('Condition')).toBeInTheDocument();
    expect(screen.getByText('£3.0k unrealised gain (+75.0%)')).toBeInTheDocument();
    expect(screen.queryByText('Yield')).not.toBeInTheDocument();
  });

  it('shows the real trailing yield, labelled Yield, when the backend sends one (#7019)', async () => {
    const [vusa, wilt] = portfolio.accounts[0].holdings;
    mocks.getPortfolio.mockResolvedValue({
      ...portfolio,
      accounts: [
        {
          ...portfolio.accounts[0],
          holdings: [{ ...vusa, yield_pct: 3.24 }, wilt],
        },
      ],
    });
    renderPlot('/plot/crops/VUSA.L');

    expect(await screen.findByText('Yield')).toBeInTheDocument();
    expect(
      screen.getByText('3.2% trailing 12-month income yield')
    ).toBeInTheDocument();
    // The yield replaces the Condition trait rather than sitting beside it.
    expect(screen.queryByText('Condition')).not.toBeInTheDocument();
    expect(
      screen.queryByText('£3.0k unrealised gain (+75.0%)')
    ).not.toBeInTheDocument();
  });

  it('shows the not-found panel for a malformed crop id rather than throwing', async () => {
    // React Router passes a bad percent-sequence through undecoded, so an
    // unguarded decodeURIComponent threw URIError mid-render and the screen
    // fell into the error boundary instead of answering the question.
    renderPlot('/plot/crops/%zz');

    expect(
      await screen.findByRole('heading', { name: 'Crop not found' })
    ).toBeInTheDocument();
  });

  it('explains itself when the ticker is not in the plot', async () => {
    renderPlot('/plot/crops/NOPE.L');

    expect(
      await screen.findByRole('heading', { name: 'Crop not found' })
    ).toBeInTheDocument();
  });
});

describe('Plot mode chores', () => {
  it('lists Trail tasks and completes one through the Trail endpoint', async () => {
    mocks.completeTrailTask.mockResolvedValue({
      ...trailPayload,
      tasks: trailPayload.tasks.map((task) => ({ ...task, completed: true })),
      xp: 160,
    });

    renderPlot('/plot/chores');

    const doIt = await screen.findByRole('button', { name: 'Do it' });
    expect(
      screen.getByText('Two holdings moved more than 5%.')
    ).toBeInTheDocument();

    fireEvent.click(doIt);
    await waitFor(() =>
      expect(mocks.completeTrailTask).toHaveBeenCalledWith('water-beds')
    );
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Do it' })).toBeNull()
    );
  });

  it('completes only the clicked chore when several daily chores are mid-list (#7002)', async () => {
    // Regression test for #7002: the "Do it" button must resolve the chore
    // to complete by its stable id, not by array position, even when other
    // chores in the list are already done either side of it. Uses chore ids
    // outside CHORE_LINKS (unlike check_overview/research_new_stock/etc,
    // which #7003 converted to a "Go"-and-navigate flow that no longer
    // self-completes via a direct click) so this still exercises a plain
    // click-to-complete chore.
    const midListPayload = {
      ...trailPayload,
      tasks: [
        {
          id: 'first_task',
          title: 'First task',
          type: 'daily',
          commentary: '',
          completed: true,
        },
        {
          id: 'second_task',
          title: 'Second task',
          type: 'daily',
          commentary: '',
          completed: false,
        },
        {
          id: 'third_task',
          title: 'Third task',
          type: 'daily',
          commentary: '',
          completed: false,
        },
        {
          id: 'fourth_task',
          title: 'Fourth task',
          type: 'daily',
          commentary: '',
          completed: true,
        },
      ],
      xp: 20,
    };
    mocks.getTrailTasks.mockResolvedValue(midListPayload);
    mocks.completeTrailTask.mockResolvedValue({
      ...midListPayload,
      tasks: midListPayload.tasks.map((task) =>
        task.id === 'third_task' ? { ...task, completed: true } : task
      ),
      xp: 30,
    });

    renderPlot('/plot/chores');

    const thirdRow = (await screen.findByText('Third task')).closest('li')!;
    const secondRow = screen.getByText('Second task').closest('li')!;

    fireEvent.click(within(thirdRow).getByRole('button', { name: 'Do it' }));

    // The clicked chore's own id is sent to the backend, not a neighbour's.
    await waitFor(() =>
      expect(mocks.completeTrailTask).toHaveBeenCalledWith('third_task')
    );
    expect(mocks.completeTrailTask).not.toHaveBeenCalledWith('second_task');

    // Only the clicked row flips to done; its untouched neighbour stays actionable.
    await waitFor(() =>
      expect(
        within(thirdRow).getByRole('button', { name: 'Done' })
      ).toBeInTheDocument()
    );
    expect(
      within(secondRow).getByRole('button', { name: 'Do it' })
    ).toBeInTheDocument();
  });

  it('links "Check overview" to the classic overview instead of self-completing (#7003)', async () => {
    mocks.getTrailTasks.mockResolvedValue({
      ...trailPayload,
      tasks: [
        {
          id: 'check_overview',
          title: 'Check overview',
          type: 'daily',
          commentary: 'Review your portfolio overview for any changes.',
          completed: false,
        },
      ],
    });

    renderPlot('/plot/chores');

    const goButton = await screen.findByRole('button', { name: 'Go' });
    fireEvent.click(goButton);

    // Navigating there is not itself completion — only the classic overview
    // page marking the pending chore visited does that (App.tsx). Clicking
    // "Go" sets the marker it reads, keyed to this chore id.
    expect(sessionStorage.getItem('allotmint:pendingChore')).toBe(
      'check_overview'
    );
    expect(mocks.completeTrailTask).not.toHaveBeenCalled();
  });

  it('links "Adjust your alert threshold" and "Create your first savings goal" to their real pages without a pending-visit marker', async () => {
    mocks.getTrailTasks.mockResolvedValue({
      ...trailPayload,
      tasks: [
        {
          id: 'set_alert_threshold',
          title: 'Adjust your alert threshold',
          type: 'once',
          commentary: '',
          completed: false,
        },
        {
          id: 'create_goal',
          title: 'Create your first savings goal',
          type: 'once',
          commentary: '',
          completed: false,
        },
      ],
    });

    renderPlot('/plot/chores');

    const [thresholdGo] = await screen.findAllByRole('button', { name: 'Go' });
    fireEvent.click(thresholdGo);

    // These two are already completed server-side once real data exists (a
    // custom threshold / a saved goal), so there is nothing for a visit
    // marker to trigger and the click never self-completes.
    expect(sessionStorage.getItem('allotmint:pendingChore')).toBeNull();
    expect(mocks.completeTrailTask).not.toHaveBeenCalled();
  });

  it('falls back to the Quests endpoint when Trail is unavailable', async () => {
    mocks.getTrailTasks.mockRejectedValue(new Error('404'));
    mocks.getQuests.mockResolvedValue({
      quests: [{ id: 'check_in', title: 'Check in', xp: 10, completed: false }],
      xp: 40,
      streak: 1,
    });

    renderPlot('/plot/chores');

    expect(await screen.findByText('Check in')).toBeInTheDocument();
    expect(screen.getByText('10 XP')).toBeInTheDocument();
  });

  it('says so when neither progress endpoint is available', async () => {
    mocks.getTrailTasks.mockRejectedValue(new Error('404'));
    mocks.getQuests.mockRejectedValue(new Error('404'));

    renderPlot('/plot/chores');

    expect(
      await screen.findByText(/Neither the Trail nor the Quests endpoint/)
    ).toBeInTheDocument();
  });
});

describe('Plot mode streak path', () => {
  it("stamps the week from the Trail's real per-day totals", async () => {
    renderPlot();

    const history = await screen.findByRole('list', {
      name: 'Chore history for the last week',
    });
    // Two full days and one partial, from the fixture's daily_totals.
    expect(
      within(history).getByText('2026-08-23: 2 of 2 chores done')
    ).toBeInTheDocument();
    expect(
      within(history).getByText('2026-08-24: 1 of 2 chores done')
    ).toBeInTheDocument();
    // Days the backend has no record for stay blank rather than being guessed.
    expect(
      within(history).getByText('2026-08-18: no chores recorded')
    ).toBeInTheDocument();
  });
});

describe('Plot mode propagator', () => {
  it('shows holdings still inside their minimum holding period', async () => {
    renderPlot();

    expect(await screen.findByText('Holding period (1)')).toBeInTheDocument();
    expect(screen.getByText('4 / 30 days')).toBeInTheDocument();
    expect(screen.getByText('Ready 2026-09-19')).toBeInTheDocument();
  });

  it('spells out the holding period on the crop detail screen', async () => {
    renderPlot('/plot/crops/WILT.L');

    expect(
      await screen.findByText(/in its minimum holding period until 2026-09-19/)
    ).toBeInTheDocument();
  });

  it('lists approval-blocked holdings as "Needs approval", outside the propagator count (#10812)', async () => {
    const [vusa, wilt] = portfolio.accounts[0].holdings;
    const bp = {
      ...vusa,
      ticker: 'BP.L',
      name: 'BP',
      days_held: 524,
      sell_eligible: false,
      sell_block_reason: 'needs_approval',
      days_until_eligible: null,
      next_eligible_sell_date: '2025-06-06',
    };
    mocks.getPortfolio.mockResolvedValue({
      ...portfolio,
      accounts: [{ ...portfolio.accounts[0], holdings: [bp, wilt] }],
    });
    renderPlot();

    // Only WILT.L is still serving its hold period.
    expect(await screen.findByText('Holding period (1)')).toBeInTheDocument();
    expect(screen.getByText('Needs approval (1)')).toBeInTheDocument();
    expect(screen.getByText('Needs approval')).toBeInTheDocument();
    expect(screen.queryByText('Not yet sellable')).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Open Trading Rules' })
    ).toHaveAttribute('href', '/trading-rules');
  });

  it('says "needs approval" on the crop detail of an approval-blocked holding (#10812)', async () => {
    const [vusa, wilt] = portfolio.accounts[0].holdings;
    mocks.getPortfolio.mockResolvedValue({
      ...portfolio,
      accounts: [
        {
          ...portfolio.accounts[0],
          holdings: [
            {
              ...vusa,
              sell_eligible: false,
              sell_block_reason: 'needs_approval',
              days_until_eligible: null,
            },
            wilt,
          ],
        },
      ],
    });
    renderPlot('/plot/crops/VUSA.L');

    expect(
      await screen.findByText(/Held 500 days · needs approval/)
    ).toBeInTheDocument();
  });

  it('keeps a sell_eligible: false holding in the propagator with no known countdown, as indeterminate not fabricated-ready (#7184)', async () => {
    // The exact alex-fixture shape from #7184: sell_eligible: false with
    // days_until_eligible: 0 and no is_stale flag at all.
    const notYetLiftable: Portfolio = {
      owner: 'alex',
      as_of: '2026-08-25',
      trades_this_month: 0,
      trades_remaining: 5,
      total_value_estimate_gbp: 300,
      accounts: [
        {
          account_type: 'gia',
          currency: 'GBP',
          owner: 'alex',
          value_estimate_gbp: 300,
          holdings: [
            {
              ticker: 'HFEL.L',
              name: 'HFEL',
              units: 10,
              market_value_gbp: 300,
              days_held: 364,
              sell_eligible: false,
              days_until_eligible: 0,
            },
          ],
        },
      ],
    };
    mocks.getPortfolio.mockResolvedValue(notYetLiftable);

    renderPlot();

    expect(await screen.findByText('Holding period (1)')).toBeInTheDocument();
    expect(screen.getByText('Not yet sellable')).toBeInTheDocument();
    // Never a fabricated ready date, and never "cleared"/"can be lifted".
    expect(screen.queryByText(/^Ready /)).toBeNull();
    expect(screen.queryByText(/cleared the propagator/)).toBeNull();
  });
});

describe('Plot mode season track', () => {
  it('counts down the real UK tax year from the allowances endpoint', async () => {
    renderPlot('/plot/season');

    expect(
      await screen.findByRole('heading', { name: /Growing season 2026\/27/ })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/^Ends in \d+ days? and \d+ hours?$/)
    ).toBeInTheDocument();
  });

  it('shows one progress bar per category toward the next unearned tier', async () => {
    renderPlot('/plot/season');

    // £10,000 plot value clears the £1k and £10k tiers but not £50k — the
    // group heading still counts every tier, but the row only calls out the
    // next one instead of repeating the same current value four times.
    expect(
      await screen.findByRole('heading', { name: /Grow the plot \(2\/4\)/ })
    ).toBeInTheDocument();
    // The goal description renders instead of a unit-less "Next: £50.0k"
    // (#7194) — the row now states what the tier is actually asking for.
    expect(screen.getByText('Grow the plot to £50.0k')).toBeInTheDocument();
    // £5,000 of allowance used clears the first tier only.
    expect(
      screen.getByRole('heading', { name: /Feed the beds \(2\/4\)/ })
    ).toBeInTheDocument();
    expect(
      screen.getByText("Use £10.0k of this season's allowances")
    ).toBeInTheDocument();
  });

  it("labels the streak and rank categories as the user's own progress (#7191)", async () => {
    renderPlot('/plot/season');

    await screen.findByRole('heading', { name: /Keep the streak/ });
    expect(
      screen.getAllByText(
        "Your progress — earned from your own chores, not from this grower's plot."
      )
    ).toHaveLength(2);
  });

  it('derives the season from the calendar when the backend reports no tax year (#7195)', async () => {
    mocks.getAllowances.mockResolvedValue({
      owner: 'steve',
      tax_year: null,
      allowances: {},
    });
    renderPlot('/plot/season');

    const { label } = seasonFromCalendar(new Date());
    expect(
      await screen.findByRole('heading', {
        name: new RegExp(`Growing season ${label}`),
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/^Ends in \d+ days? and \d+ hours?$|^Ends in \d+ hours?$/)
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/No tax year reported for this grower/)
    ).toBeNull();
  });

  it('counts down from the calendar and drops "Feed the beds" when the allowances fetch fails (#7195)', async () => {
    mocks.getAllowances.mockRejectedValue(
      Object.assign(new Error('HTTP 402 - Payment Required'), { status: 402 })
    );
    renderPlot('/plot/season');

    const { label } = seasonFromCalendar(new Date());
    // 4 groups × 4 tiers: the denominator only counts reachable milestones.
    expect(
      await screen.findByRole('heading', {
        name: new RegExp(`Growing season ${label} \\(\\d+/16\\)`),
      })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: /Feed the beds/ })
    ).toBeNull();
    expect(
      screen.queryByText(/No tax year reported for this grower/)
    ).toBeNull();
  });
});

describe('Plot mode roster search and favourites', () => {
  it('filters the roster by a free-text search', async () => {
    renderPlot('/plot/crops');

    const search = await screen.findByRole('searchbox', {
      name: 'Search crops',
    });
    fireEvent.change(search, { target: { value: 'wilting' } });

    expect(
      screen.getByRole('heading', { name: /Crop roster \(1\/2\)/ })
    ).toBeInTheDocument();
    expect(screen.getByText('WILT.L')).toBeInTheDocument();
    expect(screen.queryByText('VUSA.L')).toBeNull();

    fireEvent.change(search, { target: { value: 'no such crop' } });
    expect(
      screen.getByText('No crops match those filters.')
    ).toBeInTheDocument();
  });

  it('marks a favourite, persists it, and filters on it', async () => {
    renderPlot('/plot/crops');

    const star = await screen.findByRole('button', {
      name: 'Add VUSA.L to favourites',
    });
    fireEvent.click(star);
    expect(
      screen.getByRole('button', { name: 'Remove VUSA.L from favourites' })
    ).toHaveAttribute('aria-pressed', 'true');

    // Marks are this browser's own, namespaced per grower.
    expect(
      JSON.parse(
        window.localStorage.getItem('allotmint:plot:favourites:steve') ?? '[]'
      )
    ).toEqual(['VUSA.L']);

    fireEvent.click(screen.getByRole('button', { name: /Favourites \(1\)/ }));
    expect(
      screen.getByRole('heading', { name: /Crop roster \(1\/2\)/ })
    ).toBeInTheDocument();
    expect(screen.queryByText('WILT.L')).toBeNull();
  });
});

describe('Plot mode provider hardening', () => {
  it("does not leave the previous grower's figures on screen when a switch fails", async () => {
    mocks.getOwners.mockResolvedValue([
      { owner: 'steve', accounts: ['stocks-isa'] },
      { owner: 'alex', accounts: ['stocks-isa'] },
    ]);
    renderPlot();

    const hud = screen.getByRole('banner');
    await waitFor(() =>
      expect(within(hud).getByText('£10.0k')).toBeInTheDocument()
    );

    mocks.getPortfolio.mockRejectedValue(new Error('alex is unavailable'));
    fireEvent.change(screen.getByLabelText('Grower'), {
      target: { value: 'alex' },
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'alex is unavailable'
    );
    // Steve's plot value must not still be sitting under Alex's name.
    expect(within(hud).queryByText('£10.0k')).toBeNull();
  });

  it('keeps "Your progress" session-wide while the plot figures follow the grower (#7191)', async () => {
    mocks.getOwners.mockResolvedValue([
      { owner: 'steve', accounts: ['stocks-isa'] },
      { owner: 'alex', accounts: ['stocks-isa'] },
    ]);
    renderPlot();

    const hud = screen.getByRole('banner');
    await waitFor(() =>
      expect(within(hud).getByText('£10.0k')).toBeInTheDocument()
    );
    const progressBefore = within(hud).getByRole('group', {
      name: 'Your progress',
    });
    expect(
      within(progressBefore).getByText('Level 3 · 0/150 XP')
    ).toBeInTheDocument();

    mocks.getPortfolio.mockResolvedValue({
      ...portfolio,
      owner: 'alex',
      total_value_estimate_gbp: 20_000,
      accounts: portfolio.accounts.map((account) => ({
        ...account,
        owner: 'alex',
        value_estimate_gbp: 20_000,
      })),
    });
    fireEvent.change(screen.getByLabelText('Grower'), {
      target: { value: 'alex' },
    });

    await waitFor(() =>
      expect(within(hud).getByText('£20.0k')).toBeInTheDocument()
    );
    expect(within(hud).queryByText('£10.0k')).toBeNull();
    // `/trail` is not owner-scoped: the same session progress is shown under
    // the "Your progress" label for Alex, not as Alex's own rank/XP.
    const progressAfter = within(hud).getByRole('group', {
      name: 'Your progress',
    });
    expect(
      within(progressAfter).getByText('Level 3 · 0/150 XP')
    ).toBeInTheDocument();
    expect(
      within(progressAfter).getByTitle('Consecutive days of chores done')
    ).toHaveTextContent('3');
    expect(mocks.getTrailTasks).toHaveBeenCalledTimes(2);
    expect(mocks.getTrailTasks).toHaveBeenLastCalledWith();
  });

  it('stops loading with a distinct message when grower discovery fails', async () => {
    mocks.getOwners.mockRejectedValue(new Error('offline'));
    renderPlot();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load the list of growers.'
    );
    // The spinner must not be left running with no way out.
    expect(screen.queryByText(/Walking down to the allotment/)).toBeNull();
    expect(
      screen.getByRole('button', { name: /try again/i })
    ).toBeInTheDocument();
  });

  it('says so when the account genuinely has no growers', async () => {
    mocks.getOwners.mockResolvedValue([]);
    renderPlot();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No growers found for this account.'
    );
  });

  it('keeps at most one chore completion in flight', async () => {
    // Each reply is a whole server snapshot, so two in flight resolve
    // last-write-wins and an out-of-order pair can un-tick a done chore.
    // Serialising is the mechanism that prevents that, so it is what is
    // tested here — across two different rows, since #7188 gave each row
    // its own pending/disabled state, so a second click on the *same*
    // still-in-flight button is now a UI no-op rather than something that
    // reaches PlotDataContext at all.
    const twoOutstanding = {
      ...trailPayload,
      tasks: [
        { ...trailPayload.tasks[0], id: 'water-beds', completed: false },
        {
          ...trailPayload.tasks[1],
          id: 'weed-the-path',
          title: 'Weed the path',
          type: 'daily' as const,
          completed: false,
        },
      ],
    };
    const trailWith = (done: string[]) => ({
      ...twoOutstanding,
      tasks: twoOutstanding.tasks.map((task) => ({
        ...task,
        completed: done.includes(task.id),
      })),
    });
    mocks.getTrailTasks.mockResolvedValue(twoOutstanding);

    let resolveFirst: (value: unknown) => void = () => {};
    mocks.completeTrailTask
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockImplementationOnce(async () =>
        trailWith(['water-beds', 'weed-the-path'])
      );

    renderPlot('/plot/chores');

    const [firstDoIt, secondDoIt] = await screen.findAllByRole('button', {
      name: 'Do it',
    });
    fireEvent.click(firstDoIt);
    fireEvent.click(secondDoIt);

    await waitFor(() =>
      expect(mocks.completeTrailTask).toHaveBeenCalledTimes(1)
    );
    // The second row's completion stays queued in the chain while the
    // first request is unresolved.
    expect(mocks.completeTrailTask).toHaveBeenCalledTimes(1);

    resolveFirst(trailWith(['water-beds']));
    await waitFor(() =>
      expect(mocks.completeTrailTask).toHaveBeenCalledTimes(2)
    );
  });

  it('still fires a queued completion after the one ahead of it in the chain fails', async () => {
    // completionChain.current is reassigned via `.catch(() => {})` so it
    // always resolves regardless of an individual attempt's outcome
    // (PlotDataContext.tsx) — this is what stops one row's failed POST from
    // wedging every completion queued behind it. The earlier "keeps at most
    // one completion in flight" test only covers the chain surviving an
    // attempt that already settled *successfully*; this covers the failure
    // case explicitly.
    const twoOutstanding = {
      ...trailPayload,
      tasks: [
        { ...trailPayload.tasks[0], id: 'water-beds', completed: false },
        {
          ...trailPayload.tasks[1],
          id: 'weed-the-path',
          title: 'Weed the path',
          type: 'daily' as const,
          completed: false,
        },
      ],
    };
    mocks.getTrailTasks.mockResolvedValue(twoOutstanding);

    let rejectFirst: (reason?: unknown) => void = () => {};
    mocks.completeTrailTask
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirst = reject;
          })
      )
      .mockImplementationOnce(async () => ({
        ...twoOutstanding,
        tasks: twoOutstanding.tasks.map((task) => ({
          ...task,
          completed: task.id === 'weed-the-path',
        })),
      }));

    renderPlot('/plot/chores');

    const [firstDoIt, secondDoIt] = await screen.findAllByRole('button', {
      name: 'Do it',
    });
    fireEvent.click(firstDoIt);
    fireEvent.click(secondDoIt);

    await waitFor(() =>
      expect(mocks.completeTrailTask).toHaveBeenCalledTimes(1)
    );

    rejectFirst(new Error('water-beds completion failed'));

    // The second row's queued completion still reaches the network despite
    // the first one ahead of it in the chain rejecting.
    await waitFor(() =>
      expect(mocks.completeTrailTask).toHaveBeenCalledTimes(2)
    );
    expect(
      await screen.findByRole('button', { name: 'Done' })
    ).toBeInTheDocument();
  });
});

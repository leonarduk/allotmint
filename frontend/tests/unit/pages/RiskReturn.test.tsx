import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RiskReturn, { PointTooltip } from '@/pages/RiskReturn';
import {
  getBenchmarkRiskReturn,
  getGroupRiskReturn,
  getGroups,
  getOwners,
  getStrategies,
  getStrategyRiskReturn,
} from '@/api';
import { AuthContext } from '@/AuthContext';

vi.mock('@/api', () => ({
  getBenchmarkRiskReturn: vi.fn(),
  getGroupRiskReturn: vi.fn(),
  getGroups: vi.fn(),
  getOwners: vi.fn(),
  getStrategies: vi.fn(),
  getStrategyRiskReturn: vi.fn(),
}));

const groupMock = getGroupRiskReturn as unknown as vi.Mock;
const benchmarkMock = getBenchmarkRiskReturn as unknown as vi.Mock;
const strategiesMock = getStrategies as unknown as vi.Mock;
const strategyMock = getStrategyRiskReturn as unknown as vi.Mock;

const strategy = (id: string, name: string) => ({
  id,
  name,
  description: '',
  source: '',
  uk_mapping: '',
  targets: {},
  builtin: true,
});

describe('RiskReturn page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    (getGroups as unknown as vi.Mock).mockResolvedValue([
      { slug: 'all', name: 'All', members: ['steve', 'lucy'] },
    ]);
    (getOwners as unknown as vi.Mock).mockResolvedValue([
      { owner: 'steve', accounts: ['isa'], full_name: 'Steve' },
    ]);
    groupMock.mockResolvedValue({
      group: 'all',
      days: 365,
      start: '2025-10-07',
      end: '2026-10-07',
      missing_members: ['lucy'],
      points: [
        {
          kind: 'group',
          owner: null,
          account: null,
          period_return: 0.05,
          annualised_return: null,
          volatility: 0.1,
        },
        {
          kind: 'account',
          owner: 'steve',
          account: 'isa',
          period_return: 0.1,
          annualised_return: null,
          volatility: 0.2,
        },
      ],
    });
    strategiesMock.mockResolvedValue({
      strategies: [
        strategy('permanent', 'Permanent Portfolio'),
        strategy('golden_butterfly', 'Golden Butterfly'),
        strategy('swensen', 'Swensen'),
      ],
      active: null,
    });
    strategyMock.mockImplementation(
      (_owner: string, id: string, days: number) =>
        Promise.resolve({
          id,
          name: id === 'swensen' ? 'Swensen' : 'Golden Butterfly',
          builtin: true,
          targets: {},
          days,
          start: '',
          end: '',
          series:
            id === 'swensen'
              ? { equity: 'VWRL.L' }
              : { broad_equity: 'VWRL.L', gold: 'PHAU.L' },
          missing: id === 'swensen' ? ['property'] : [],
          return_basis: id === 'swensen' ? null : 'total',
          cash_rate: 0.04,
          period_return: id === 'swensen' ? null : 0.06,
          annualised_return: null,
          volatility: id === 'swensen' ? null : 0.08,
        })
    );
    benchmarkMock.mockImplementation((ticker: string, days: number) =>
      ticker === '^GSPC'
        ? Promise.reject(new Error('no data'))
        : Promise.resolve({
            ticker,
            days,
            start: '',
            end: '',
            period_return: 0.08,
            annualised_return: null,
            volatility: 0.13,
          })
    );
  });

  it('shows a chart skeleton status while the points load (#11704)', async () => {
    groupMock.mockReturnValue(new Promise(() => {}));
    const { container } = render(<RiskReturn />);

    expect((await screen.findAllByRole('status')).length).toBeGreaterThan(0);
    expect(container.querySelector('.animate-pulse')).not.toBeNull();
  });

  it('lists portfolio series and pre-populated index benchmarks', async () => {
    render(<RiskReturn />);

    expect(
      await screen.findByRole('checkbox', { name: 'Entire portfolio' })
    ).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Steve ISA' })).toBeChecked();
    expect(
      screen.getByText(/No transaction history for lucy/)
    ).toBeInTheDocument();
    expect(groupMock).toHaveBeenCalledWith('all', 365);
    for (const ticker of ['^FTSE', '^IXIC', '^GSPC']) {
      expect(benchmarkMock).toHaveBeenCalledWith(ticker, 365);
    }
    expect(
      screen.getByRole('checkbox', { name: /FTSE 100/ })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: /NASDAQ/ })
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole('checkbox', { name: /S&P 500.*no data/ })
      ).toBeInTheDocument()
    );
  });

  it('shows name and sector when hovering a legend entry', async () => {
    window.localStorage.setItem(
      'riskReturn.benchmarks',
      JSON.stringify([
        { ticker: '^FTSE', label: 'FTSE 100' },
        { ticker: 'FCIT.L', label: 'FCIT.L' },
      ])
    );
    benchmarkMock.mockImplementation((ticker: string, days: number) =>
      Promise.resolve({
        ticker,
        days,
        start: '',
        end: '',
        name: ticker === 'FCIT.L' ? 'F&C Investment Trust' : null,
        sector: ticker === 'FCIT.L' ? 'Global' : null,
        period_return: 0.08,
        annualised_return: null,
        volatility: 0.13,
      })
    );
    render(<RiskReturn />);

    const fcit = await screen.findByRole('checkbox', { name: 'FCIT.L' });
    await waitFor(() =>
      expect(fcit.closest('label')).toHaveAttribute(
        'title',
        'FCIT.L\nF&C Investment Trust\nGlobal'
      )
    );
    expect(
      screen.getByRole('checkbox', { name: 'FTSE 100' }).closest('label')
    ).toHaveAttribute(
      'title',
      'FTSE 100\nMarket index\nprice return, local currency'
    );
    expect(
      screen.getByRole('checkbox', { name: 'FCIT.L' }).closest('label')
    ).not.toHaveAttribute('title', expect.stringContaining('price return'));
  });

  it('starts the risk-free rate at the configured one and remembers an override', async () => {
    groupMock.mockResolvedValue({
      group: 'all',
      days: 365,
      start: '',
      end: '',
      missing_members: [],
      points: [],
      risk_free_rate: 0.04,
    });
    render(<RiskReturn />);

    const input = screen.getByLabelText(/Risk-free rate/);
    await waitFor(() => expect(input).toHaveValue(4));

    fireEvent.change(input, { target: { value: '3.5' } });

    expect(input).toHaveValue(3.5);
    expect(window.localStorage.getItem('riskReturn.riskFreePct')).toBe('3.5');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: '30' } });

    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Using 4%');

    // Clearing the box means "use the configured rate": not an error.
    fireEvent.change(input, { target: { value: '' } });

    expect(input).not.toHaveAttribute('aria-invalid');
    expect(input).toHaveAttribute('placeholder', '4');
    expect(screen.queryByRole('status')).not.toBeInTheDocument(); // ...and is not remembered, so the next visit follows the configured rate.
    expect(window.localStorage.getItem('riskReturn.riskFreePct')).toBeNull();
  });

  it('warns that short periods are noisy, but not from 3 years', async () => {
    const { rerender } = render(<RiskReturn />);
    await screen.findByRole('checkbox', { name: 'Entire portfolio' });

    expect(screen.getByText(/shorter than 3 years/)).toBeInTheDocument();

    rerender(<RiskReturn days={365 * 3} />);

    await waitFor(() =>
      expect(screen.queryByText(/shorter than 3 years/)).not.toBeInTheDocument()
    );
  });

  it('hides a series when unticked and remembers it', async () => {
    render(<RiskReturn />);

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Steve ISA' }));

    expect(
      screen.getByRole('checkbox', { name: 'Steve ISA' })
    ).not.toBeChecked();
    expect(
      JSON.parse(window.localStorage.getItem('riskReturn.hidden') ?? '[]')
    ).toEqual(['account:steve:isa']);
  });

  it('adds a typed ticker and removes a benchmark', async () => {
    render(<RiskReturn />);
    await screen.findByRole('checkbox', { name: 'Entire portfolio' });

    fireEvent.change(screen.getByLabelText('Add index or ticker'), {
      target: { value: 'vwrl.l' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(benchmarkMock).toHaveBeenCalledWith('VWRL.L', 365)
    );
    expect(
      screen.getByRole('checkbox', { name: /^VWRL\.L/ })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove NASDAQ' }));
    expect(
      screen.queryByRole('checkbox', { name: /NASDAQ/ })
    ).not.toBeInTheDocument();
    expect(window.localStorage.getItem('riskReturn.benchmarks')).not.toContain(
      '^IXIC'
    );
  });

  it('adds strategies from the strategy library and removes them', async () => {
    render(<RiskReturn />);

    const picker = await screen.findByRole('combobox', {
      name: 'Add a strategy…',
    });
    // Strategies come from the first group member with accounts.
    expect(strategiesMock).toHaveBeenCalledWith('steve');

    fireEvent.change(picker, { target: { value: 'golden_butterfly' } });

    await waitFor(() =>
      expect(strategyMock).toHaveBeenCalledWith(
        'steve',
        'golden_butterfly',
        365
      )
    );
    const toggle = await screen.findByRole('checkbox', {
      name: 'Golden Butterfly',
    });
    expect(toggle).toBeChecked();
    await waitFor(() =>
      expect(toggle.closest('label')).toHaveAttribute(
        'title',
        'Golden Butterfly\nPriced on stand-ins: broad_equity VWRL.L, gold PHAU.L'
      )
    );
    expect(
      JSON.parse(window.localStorage.getItem('riskReturn.strategies') ?? '[]')
    ).toEqual([{ id: 'golden_butterfly', label: 'Golden Butterfly' }]);
    // Already on the chart, so no longer offered.
    expect(
      screen.queryByRole('option', { name: 'Golden Butterfly' })
    ).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: 'Remove Golden Butterfly' })
    );
    expect(
      screen.queryByRole('checkbox', { name: 'Golden Butterfly' })
    ).not.toBeInTheDocument();
  });

  it("offers the signed-in user's strategies when no group member has an account (#10815)", async () => {
    (getGroups as unknown as vi.Mock).mockResolvedValue([
      { slug: 'all', name: 'All', members: ['lucy'] },
    ]);
    (getOwners as unknown as vi.Mock).mockResolvedValue([
      { owner: 'alex', accounts: ['isa'], email: 'alex@example.com' },
      { owner: 'steve', accounts: ['isa'], email: 'steve@example.com' },
    ]);
    render(
      <AuthContext.Provider
        value={{
          user: { email: 'steve@example.com' },
          setUser: () => {},
          logout: null,
          setLogout: () => {},
          demoReadOnly: false,
          setDemoReadOnly: () => {},
        }}
      >
        <RiskReturn />
      </AuthContext.Provider>
    );

    await waitFor(() => expect(strategiesMock).toHaveBeenCalledWith('steve'));
    expect(strategiesMock).not.toHaveBeenCalledWith('alex');
  });

  it('says which asset classes a strategy has no prices for', async () => {
    window.localStorage.setItem(
      'riskReturn.strategies',
      JSON.stringify([{ id: 'swensen', label: 'Swensen' }])
    );
    render(<RiskReturn />);

    expect(
      await screen.findByRole('checkbox', {
        name: /Swensen.*no price history for property/,
      })
    ).toBeInTheDocument();
  });

  it('rejects an invalid ticker', async () => {
    render(<RiskReturn />);
    await screen.findByRole('checkbox', { name: 'Entire portfolio' });

    fireEvent.change(screen.getByLabelText('Add index or ticker'), {
      target: { value: '../x' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enter a ticker such as ^FTSE or VWRL.L.'
    );
  });

  it('refetches everything for a longer window', async () => {
    const { rerender } = render(<RiskReturn />);
    await screen.findByRole('checkbox', { name: 'Entire portfolio' });

    rerender(<RiskReturn days={365 * 3} />);

    await waitFor(() => expect(groupMock).toHaveBeenCalledWith('all', 365 * 3));
    await waitFor(() =>
      expect(benchmarkMock).toHaveBeenCalledWith('^FTSE', 365 * 3)
    );
    expect(screen.getAllByText('Annualised return').length).toBeGreaterThan(0);
  });

  it.each(['steve', 'Steve'])(
    'narrows the portfolio series to owner %s (#12003)',
    async (owner) => {
      render(<RiskReturn owner={owner} />);

      expect(
        await screen.findByRole('checkbox', { name: 'Steve ISA' })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('checkbox', { name: 'Entire portfolio' })
      ).not.toBeInTheDocument();
      // Another member's missing history is not this owner's concern.
      expect(
        screen.queryByText(/No transaction history for lucy/)
      ).not.toBeInTheDocument();
    }
  );

  it('fetches every series over a 10-year window', async () => {
    window.localStorage.setItem(
      'riskReturn.strategies',
      JSON.stringify([{ id: 'golden_butterfly', label: 'Golden Butterfly' }])
    );
    render(<RiskReturn days={365 * 10} />);
    await screen.findByRole('checkbox', { name: /Entire portfolio/ });
    await waitFor(() => expect(groupMock).toHaveBeenCalledWith('all', 3650));
    await waitFor(() =>
      expect(benchmarkMock).toHaveBeenCalledWith('^FTSE', 3650)
    );
    await waitFor(() =>
      expect(strategyMock).toHaveBeenCalledWith(
        'steve',
        'golden_butterfly',
        3650
      )
    );
  });

  it('offers a Retry that refetches the portfolio series after a failed load (#7115)', async () => {
    groupMock.mockRejectedValueOnce(new Error('risk/return down'));

    render(<RiskReturn />);

    expect(await screen.findByText('risk/return down')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(
      await screen.findByRole('checkbox', { name: 'Steve ISA' })
    ).toBeChecked();
    expect(screen.queryByText('risk/return down')).not.toBeInTheDocument();
    expect(groupMock).toHaveBeenCalledTimes(2);
  });
});

describe('RiskReturn benchmark retry', () => {
  it('refetches a failed benchmark when it is removed and re-added', async () => {
    window.localStorage.clear();
    (getGroups as unknown as vi.Mock).mockResolvedValue([]);
    (getOwners as unknown as vi.Mock).mockResolvedValue([]);
    groupMock.mockResolvedValue({
      group: 'all',
      days: 365,
      start: '',
      end: '',
      missing_members: [],
      points: [],
    });
    benchmarkMock.mockReset();
    benchmarkMock.mockRejectedValue(new Error('down'));
    render(<RiskReturn />);

    await screen.findByRole('checkbox', { name: /S&P 500.*no data/ });
    fireEvent.click(screen.getByRole('button', { name: 'Remove S&P 500' }));
    fireEvent.change(screen.getByLabelText('Add a common index…'), {
      target: { value: '^GSPC' },
    });

    await waitFor(() =>
      expect(
        benchmarkMock.mock.calls.filter(([t]) => t === '^GSPC')
      ).toHaveLength(2)
    );
  });
});

describe('RiskReturn average line', () => {
  it('is on by default and remembers being switched off', async () => {
    window.localStorage.clear();
    (getGroups as unknown as vi.Mock).mockResolvedValue([]);
    (getOwners as unknown as vi.Mock).mockResolvedValue([]);
    groupMock.mockResolvedValue({
      group: 'all',
      days: 365,
      start: '',
      end: '',
      missing_members: [],
      points: [],
    });
    benchmarkMock.mockReset();
    benchmarkMock.mockRejectedValue(new Error('down'));
    render(<RiskReturn />);

    const toggle = await screen.findByRole('checkbox', {
      name: /Show average line/,
    });
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);

    expect(toggle).not.toBeChecked();
    expect(window.localStorage.getItem('riskReturn.showAverage')).toBe('false');
  });
});

describe('RiskReturn average line rendering', () => {
  it('draws the line through the average of the plotted points, and removes it when switched off', async () => {
    window.localStorage.clear();
    (getGroups as unknown as vi.Mock).mockResolvedValue([]);
    (getOwners as unknown as vi.Mock).mockResolvedValue([]);
    groupMock.mockResolvedValue({
      group: 'all',
      days: 365,
      start: '',
      end: '',
      missing_members: [],
      points: [
        {
          kind: 'group',
          owner: null,
          account: null,
          period_return: 0.05,
          annualised_return: null,
          volatility: 0.1,
        },
        {
          kind: 'account',
          owner: 'steve',
          account: 'isa',
          period_return: 0.15,
          annualised_return: null,
          volatility: 0.2,
        },
      ],
    });
    benchmarkMock.mockReset();
    benchmarkMock.mockRejectedValue(new Error('down'));
    const { container } = render(<RiskReturn />);

    // No owner names are mocked here, so the label uses the slug.
    await screen.findByRole('checkbox', { name: 'steve ISA' });
    const averageLineEl = () =>
      container.querySelector(
        '.recharts-reference-line-line[stroke="var(--surface-muted-color)"]'
      );
    await waitFor(() => expect(averageLineEl()).not.toBeNull());

    fireEvent.click(
      screen.getByRole('checkbox', { name: /Show average line/ })
    );

    await waitFor(() => expect(averageLineEl()).toBeNull());
  });
});

describe('RiskReturn average line before the rate loads', () => {
  it('waits for the configured rate instead of drawing the line at 0%', async () => {
    window.localStorage.clear();
    (getGroups as unknown as vi.Mock).mockResolvedValue([]);
    (getOwners as unknown as vi.Mock).mockResolvedValue([]);
    let resolveGroup: (value: unknown) => void = () => {};
    groupMock.mockReturnValue(
      new Promise((resolve) => {
        resolveGroup = resolve;
      })
    );
    benchmarkMock.mockReset();
    benchmarkMock.mockImplementation((ticker: string, days: number) =>
      Promise.resolve({
        ticker,
        days,
        start: '',
        end: '',
        period_return: ticker === '^FTSE' ? 0.08 : 0.12,
        annualised_return: null,
        volatility: ticker === '^FTSE' ? 0.13 : 0.2,
      })
    );
    const { container } = render(<RiskReturn />);
    const averageLineEl = () =>
      container.querySelector(
        '.recharts-reference-line-line[stroke="var(--surface-muted-color)"]'
      );

    // Benchmarks are plotted, but the group (and its rate) is still loading.
    await waitFor(() =>
      expect(benchmarkMock).toHaveBeenCalledWith('^IXIC', 365)
    );
    expect(averageLineEl()).toBeNull();

    resolveGroup({
      group: 'all',
      days: 365,
      start: '',
      end: '',
      missing_members: [],
      points: [],
      risk_free_rate: 0.04,
    });

    await waitFor(() => expect(averageLineEl()).not.toBeNull());
  });
});

describe('RiskReturn point tooltip', () => {
  const basis = (r: string, rf: string) => `(${r} - ${rf}) / vol`;
  const tooltip = (payload: Record<string, unknown>) =>
    render(
      <PointTooltip
        active
        payload={[{ payload: { label: 'Steve ISA', ...payload } as never }]}
        returnLabel="Return"
        volatilityLabel="Volatility"
        sharpeLabel="Sharpe ratio"
        sharpeBasis={basis}
        riskFreePct={4}
        average={null}
        sideLabels={{ above: 'above', below: 'below', on: 'on' }}
      />
    );

  it('shows the Sharpe ratio with the return it is measured from', () => {
    // Plotted 3y return 9% (calendar-annualised), Sharpe basis 10% (trading
    // days): the shown Sharpe reconciles with the basis line, (10 - 4) / 20.
    tooltip({ x: 20, y: 9, sharpeReturn: 10 });

    expect(screen.getByText('Sharpe ratio: 0.30')).toBeInTheDocument();
    expect(screen.getByText('(10.0% - 4.0%) / vol')).toBeInTheDocument();
  });

  it('shows a dash and no basis without the trading-day return', () => {
    tooltip({ x: 20, y: 9, sharpeReturn: null });

    expect(screen.getByText('Sharpe ratio: —')).toBeInTheDocument();
    expect(screen.queryByText(/\/ vol/)).not.toBeInTheDocument();
  });

  it('uses the plotted return for the average marker', () => {
    tooltip({ x: 20, y: 9, isAverage: true });

    expect(screen.getByText('Sharpe ratio: 0.25')).toBeInTheDocument();
    expect(screen.queryByText(/\/ vol/)).not.toBeInTheDocument();
  });
});

describe('RiskReturn average line when the group request fails', () => {
  it('still draws the line from the benchmarks', async () => {
    window.localStorage.clear();
    (getGroups as unknown as vi.Mock).mockResolvedValue([]);
    (getOwners as unknown as vi.Mock).mockResolvedValue([]);
    groupMock.mockRejectedValue(new Error('Group not found'));
    benchmarkMock.mockReset();
    benchmarkMock.mockImplementation((ticker: string, days: number) =>
      Promise.resolve({
        ticker,
        days,
        start: '',
        end: '',
        period_return: ticker === '^FTSE' ? 0.08 : 0.12,
        annualised_return: null,
        volatility: ticker === '^FTSE' ? 0.13 : 0.2,
      })
    );
    const { container } = render(<RiskReturn />);

    expect(await screen.findByText('Group not found')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        container.querySelector(
          '.recharts-reference-line-line[stroke="var(--surface-muted-color)"]'
        )
      ).not.toBeNull()
    );
  });
});

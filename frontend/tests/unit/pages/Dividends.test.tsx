import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import Dividends from '@/pages/Dividends';
import { downloadCsvText } from '@/utils/downloadCsvText';
import {
  getDividends,
  getGroupPortfolio,
  getOwners,
  getPortfolio,
  getScreenerRiskReturn,
} from '@/api';

vi.mock('@/utils/downloadCsvText', () => ({ downloadCsvText: vi.fn() }));

vi.mock('@/api', () => ({
  getDividends: vi.fn(),
  getGroupPortfolio: vi.fn(),
  getOwners: vi.fn(),
  getPortfolio: vi.fn(),
  getGbpRate: vi.fn(),
  getScreenerRiskReturn: vi.fn(),
}));

const portfolio = (owner: string, tickers: [string, string][]) => ({
  owner,
  slug: 'all',
  as_of: '2026-10-07',
  accounts: [
    {
      account_type: 'isa',
      currency: 'GBP',
      value_estimate_gbp: 0,
      holdings: tickers.map(([ticker, name]) => ({ ticker, name, units: 1 })),
    },
  ],
});

const renderPage = () => render(<Dividends />, { wrapper: MemoryRouter });

describe('Dividends page', () => {
  const dividendsMock = getDividends as unknown as vi.Mock;
  const groupMock = getGroupPortfolio as unknown as vi.Mock;
  const portfolioMock = getPortfolio as unknown as vi.Mock;
  const ownersMock = getOwners as unknown as vi.Mock;

  const riskMock = getScreenerRiskReturn as unknown as vi.Mock;

  beforeEach(() => {
    vi.clearAllMocks();
    riskMock.mockResolvedValue({ rows: [], missing: [], risk_free: {} });
    ownersMock.mockResolvedValue([
      { owner: 'alex', accounts: ['isa'] },
      { owner: 'joe', accounts: ['isa'] },
    ]);
    const recent = new Date();
    recent.setMonth(recent.getMonth() - 1);
    dividendsMock.mockResolvedValue([
      {
        owner: 'alex',
        account: 'isa',
        type: 'DIVIDEND',
        date: recent.toISOString().slice(0, 10),
        amount_minor: 1250,
        currency: 'GBP',
        ticker: 'PAY.L',
      },
      {
        owner: 'alex',
        account: 'isa',
        type: 'DIVIDEND',
        date: '2020-10-12',
        amount_minor: 500,
        currency: 'GBP',
      },
    ]);
    groupMock.mockResolvedValue(
      portfolio('all', [
        ['PAY.L', 'Payer plc'],
        ['NOPAY.L', 'Growth Fund'],
      ])
    );
    portfolioMock.mockResolvedValue(portfolio('joe', [['ONLY.L', 'Joe Fund']]));
  });

  it('shows trailing-12-month and all-time totals, and periods', async () => {
    renderPage();

    expect(
      await screen.findByTestId('dividends-trailing-12m')
    ).toHaveTextContent('£12.50');
    expect(screen.getByTestId('dividends-total')).toHaveTextContent('£17.50');
    expect(screen.getByRole('cell', { name: '2020/21' })).toBeInTheDocument();
    expect(screen.queryByTestId('dividends-skipped')).not.toBeInTheDocument();
  });

  it('says how many rows were left out for having no amount (#10062)', async () => {
    dividendsMock.mockResolvedValue([
      {
        owner: 'alex',
        account: 'isa',
        type: 'DIVIDEND',
        date: '2020-10-12',
        amount_minor: 500,
        currency: 'GBP',
      },
      {
        owner: 'alex',
        account: 'isa',
        type: 'DIVIDEND',
        date: '2020-11-12',
        amount_minor: null,
        currency: 'GBP',
      },
    ]);
    renderPage();

    expect(await screen.findByTestId('dividends-skipped')).toHaveTextContent(
      i18n.t('dividends.skippedNoAmount', { count: 1 })
    );
    expect(screen.getByTestId('dividends-total')).toHaveTextContent('£5.00');
  });

  it('keeps estimates booked income covers out of the totals and explains why (#11086)', async () => {
    dividendsMock.mockResolvedValue([
      {
        owner: 'alex',
        account: 'isa',
        type: 'DIVIDEND',
        date: '2020-10-12',
        amount_minor: 500,
        currency: 'GBP',
      },
      {
        owner: 'alex',
        account: 'isa',
        type: 'DIVIDEND',
        date: '2020-10-01',
        amount_minor: 480,
        currency: 'GBP',
        ticker: 'PAY.L',
        estimated: true,
        attribution_only: true,
      },
    ]);
    renderPage();

    expect(await screen.findByTestId('dividends-total')).toHaveTextContent(
      '£5.00'
    );
    expect(
      screen.getByTestId('dividends-attribution-only')
    ).toBeInTheDocument();
    expect(screen.getByTestId('dividends-estimated-marker')).toHaveTextContent(
      i18n.t('dividends.estimatedMarker')
    );
  });

  it('marks held instruments with no dividend history instead of showing £0.00', async () => {
    renderPage();

    const row = (await screen.findByText('NOPAY.L')).closest(
      'tr'
    ) as HTMLElement;
    expect(
      within(row).getByText(i18n.t('dividends.noHistory'))
    ).toBeInTheDocument();
    expect(row).not.toHaveTextContent('£0.00');

    const unattributed = screen
      .getByText(i18n.t('dividends.unattributed'))
      .closest('tr') as HTMLElement;
    expect(unattributed).toHaveTextContent('£5.00');
  });

  it('refetches for the selected owner', async () => {
    const { rerender } = renderPage();
    await screen.findByText('NOPAY.L');

    rerender(<Dividends owner="joe" />);

    await waitFor(() =>
      expect(dividendsMock).toHaveBeenLastCalledWith({ owner: 'joe' })
    );
    expect(portfolioMock).toHaveBeenCalledWith('joe');
    expect(await screen.findByText('ONLY.L')).toBeInTheDocument();
  });

  it("keeps only the group members' dividends (#12003)", async () => {
    render(<Dividends group="adults" members={['joe']} />, {
      wrapper: MemoryRouter,
    });

    await waitFor(() => expect(groupMock).toHaveBeenCalledWith('adults'));
    expect(
      await screen.findByTestId('dividends-total')
    ).not.toHaveTextContent('£17.50');
  });

  it('offers a Retry that refetches after a failed load (#7115)', async () => {
    dividendsMock.mockRejectedValueOnce(new Error('dividends down'));

    renderPage();

    expect(await screen.findByText('dividends down')).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('common.retry') })
    );

    expect(
      await screen.findByTestId('dividends-trailing-12m')
    ).toHaveTextContent('£12.50');
    expect(screen.queryByText('dividends down')).not.toBeInTheDocument();
    expect(dividendsMock).toHaveBeenCalledTimes(2);
  });

  it('links each holding to its research page', async () => {
    renderPage();

    expect(
      await screen.findByRole('link', { name: /PAY\.L.*Payer plc/ })
    ).toHaveAttribute('href', '/research/PAY.L');
    expect(
      screen.queryByRole('link', {
        name: i18n.t('dividends.unattributed'),
      })
    ).not.toBeInTheDocument();
  });

  it('leaves symbols the research page rejects as plain text', async () => {
    groupMock.mockResolvedValue(portfolio('all', [['^FTSE', 'FTSE index']]));
    renderPage();

    expect(await screen.findByText(/\^FTSE/)).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /FTSE/ })
    ).not.toBeInTheDocument();
  });

  it("shows each holding's 12-month yield and sorts on it", async () => {
    const group = portfolio('all', [
      ['LOW.L', 'Low'],
      ['NONE.L', 'None'],
      ['HIGH.L', 'High'],
    ]);
    const yields = [2, null, 8];
    group.accounts[0].holdings = group.accounts[0].holdings.map((h, i) => ({
      ...h,
      market_value_gbp: 100,
      income_gbp: yields[i] ?? 0,
      yield_pct: yields[i],
      income_estimated: i === 2,
    }));
    groupMock.mockResolvedValue(group);
    dividendsMock.mockResolvedValue([]);
    renderPage();

    const high = (await screen.findByText('HIGH.L')).closest('tr');
    expect(high).toHaveTextContent(
      `8.00% ${i18n.t('dividends.estimatedMarker')}`
    );
    const order = () =>
      screen
        .getAllByRole('row')
        .slice(1)
        .map((row) => row.textContent?.split(' ')[0]);
    const header = screen.getByRole('button', {
      name: i18n.t('dividends.yield12m'),
    });
    fireEvent.click(header);
    expect(order()).toEqual(['HIGH.L', 'LOW.L', 'NONE.L']);
    fireEvent.click(header);
    expect(order()).toEqual(['LOW.L', 'HIGH.L', 'NONE.L']);
  });

  it("shows each holding's 12-month total return and sorts on it", async () => {
    const group = portfolio('all', [
      ['LOW.L', 'Low'],
      ['NONE.L', 'None'],
      ['HIGH.L', 'High'],
    ]);
    const changes = [-20, null, 25];
    group.accounts[0].holdings = group.accounts[0].holdings.map((h, i) => ({
      ...h,
      market_value_gbp: 125,
      income_gbp: 0,
      change_1y_gbp: changes[i],
    }));
    groupMock.mockResolvedValue(group);
    dividendsMock.mockResolvedValue([]);
    renderPage();

    const high = (await screen.findByText('HIGH.L')).closest('tr');
    expect(high).toHaveTextContent('25.00%');
    const order = () =>
      screen
        .getAllByRole('row')
        .slice(1)
        .map((row) => row.textContent?.split(' ')[0]);
    const header = screen.getByRole('button', {
      name: i18n.t('dividends.totalReturn12m'),
    });
    fireEvent.click(header);
    expect(order()).toEqual(['HIGH.L', 'LOW.L', 'NONE.L']);
    fireEvent.click(header);
    expect(order()).toEqual(['LOW.L', 'HIGH.L', 'NONE.L']);
  });

  it('sorts both tables by any column, keeping blank values last', async () => {
    renderPage();
    await screen.findByText('NOPAY.L');
    const [periods, holdings] = screen.getAllByRole('table');
    const firstCells = (table: HTMLElement) =>
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((row) => within(row).getAllByRole('cell')[0].textContent);
    const clickHeader = (table: HTMLElement, key: string) =>
      fireEvent.click(within(table).getByRole('button', { name: i18n.t(key) }));

    const newestFirst = firstCells(periods);
    clickHeader(periods, 'dividends.periods.taxYear');
    expect(firstCells(periods)).toEqual([...newestFirst].reverse());
    clickHeader(periods, 'dividends.received');
    expect(firstCells(periods)).toEqual(newestFirst);

    const order = () => firstCells(holdings).map((text) => text?.split(' ')[0]);
    const unattributed = i18n.t('dividends.unattributed').split(' ')[0];
    for (const key of [
      'dividends.lastPaid',
      'dividends.allTime',
      'dividends.trailing12m',
      'dividends.payments',
    ]) {
      clickHeader(holdings, key);
      expect(order().at(-1)).toBe('NOPAY.L');
      clickHeader(holdings, key);
      expect(order().at(-1)).toBe('NOPAY.L');
    }
    clickHeader(holdings, 'dividends.allTime');
    expect(order()).toEqual(['PAY.L', unattributed, 'NOPAY.L']);
    clickHeader(holdings, 'dividends.allTime');
    expect(order()).toEqual([unattributed, 'PAY.L', 'NOPAY.L']);
    clickHeader(holdings, 'dividends.holding');
    expect(order()).toEqual(['NOPAY.L', 'PAY.L', unattributed]);
  });

  const riskRow = (ticker: string, volatility: number, sharpe: number) => ({
    ticker,
    requested: ticker,
    currency: 'GBP',
    return_basis: ticker === 'LOW.L' ? 'price' : 'total',
    last_date: '2026-10-07',
    windows: { '1': { gbp: { volatility, sharpe }, local: null } },
  });

  it("shows each holding's 12-month volatility and Sharpe and sorts on them", async () => {
    groupMock.mockResolvedValue(
      portfolio('all', [
        ['LOW.L', 'Low'],
        ['NONE.L', 'None'],
        ['HIGH.L', 'High'],
      ])
    );
    dividendsMock.mockResolvedValue([]);
    riskMock.mockResolvedValue({
      as_of: '2026-10-07',
      risk_free: { '1': 0.0378 },
      rows: [riskRow('LOW.L', 0.1, 1.5), riskRow('HIGH.L', 0.25, -0.5)],
      missing: ['NONE.L'],
    });
    renderPage();

    expect(await screen.findByText('25.00%')).toBeInTheDocument();
    expect(riskMock).toHaveBeenCalledWith(['HIGH.L', 'LOW.L', 'NONE.L'], {
      years: [1],
    });
    const low = screen.getByText('LOW.L').closest('tr');
    expect(low).toHaveTextContent(
      `10.00% ${i18n.t('dividends.priceOnlyMarker')}`
    );
    expect(low).toHaveTextContent('1.50');
    expect(screen.getByText(/3\.78%/)).toBeInTheDocument();
    const order = () =>
      screen
        .getAllByRole('row')
        .slice(1)
        .map((row) => row.textContent?.split(' ')[0]);
    const click = (key: string) =>
      fireEvent.click(screen.getByRole('button', { name: i18n.t(key) }));
    click('dividends.volatility12m');
    expect(order()).toEqual(['HIGH.L', 'LOW.L', 'NONE.L']);
    click('dividends.sharpe12m');
    expect(order()).toEqual(['LOW.L', 'HIGH.L', 'NONE.L']);
  });

  it('skips a risk row whose series ended more than 10 days before as_of', async () => {
    groupMock.mockResolvedValue(
      portfolio('all', [
        ['EDGE.L', 'Edge'],
        ['STALE.L', 'Stale'],
      ])
    );
    dividendsMock.mockResolvedValue([]);
    riskMock.mockResolvedValue({
      as_of: '2026-10-07',
      risk_free: { '1': 0.0378 },
      rows: [
        // Exactly 10 days behind: still current.
        { ...riskRow('EDGE.L', 0.1, 1.5), last_date: '2026-09-27' },
        // 11 days behind: stale, so it must not be shown as a current figure.
        { ...riskRow('STALE.L', 0.33, 0.7), last_date: '2026-09-26' },
      ],
      missing: [],
    });
    renderPage();

    const edge = (await screen.findByText('EDGE.L')).closest(
      'tr'
    ) as HTMLElement;
    await waitFor(() => expect(edge).toHaveTextContent('10.00%'));
    const stale = screen.getByText('STALE.L').closest('tr') as HTMLElement;
    expect(stale).not.toHaveTextContent('33.00%');
    expect(stale).not.toHaveTextContent('0.70');
    expect(
      within(stale).getAllByText(i18n.t('dividends.none')).length
    ).toBeGreaterThanOrEqual(2);
  });

  it('marks a partial-basis risk row as missing some dividends', async () => {
    groupMock.mockResolvedValue(portfolio('all', [['PARTIAL.L', 'Partial']]));
    dividendsMock.mockResolvedValue([]);
    riskMock.mockResolvedValue({
      as_of: '2026-10-07',
      risk_free: { '1': 0.0378 },
      rows: [{ ...riskRow('PARTIAL.L', 0.2, 0.9), return_basis: 'partial' }],
      missing: [],
    });
    renderPage();

    const row = (await screen.findByText('PARTIAL.L')).closest(
      'tr'
    ) as HTMLElement;
    await waitFor(() =>
      expect(row).toHaveTextContent(
        `20.00% ${i18n.t('dividends.partialDividendsMarker')}`
      )
    );
    expect(row).not.toHaveTextContent(i18n.t('dividends.priceOnlyMarker'));
  });

  it('hides the risk columns when the deployment lacks the engine', async () => {
    riskMock.mockRejectedValue(
      Object.assign(new Error('Payment required'), { status: 402 })
    );
    renderPage();

    await screen.findByText('NOPAY.L');
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: i18n.t('dividends.sharpe12m') })
      ).not.toBeInTheDocument()
    );
  });

  it('says when the risk figures could not be loaded', async () => {
    riskMock.mockRejectedValue(new Error('boom'));
    renderPage();

    expect(
      await screen.findByText(i18n.t('dividends.riskUnavailable'))
    ).toBeInTheDocument();
  });

  it("shows each position's market value across accounts and sorts on it", async () => {
    const group = portfolio('all', [
      ['SMALL.L', 'Small'],
      ['PART.L', 'Part'],
      ['BIG.L', 'Big'],
      ['BIG.L', 'Big'],
      ['PART.L', 'Part'],
    ]);
    const values = [50, 70, 1000, 234.5, null];
    group.accounts[0].holdings = group.accounts[0].holdings.map((h, i) => ({
      ...h,
      market_value_gbp: values[i],
    }));
    groupMock.mockResolvedValue(group);
    dividendsMock.mockResolvedValue([]);
    renderPage();

    const big = (await screen.findByText('BIG.L')).closest('tr');
    expect(big).toHaveTextContent('£1,234.50');
    expect(screen.getByText('PART.L').closest('tr')).not.toHaveTextContent('£');
    const order = () =>
      screen
        .getAllByRole('row')
        .slice(1)
        .map((row) => row.textContent?.split(' ')[0]);
    const header = screen.getByRole('button', {
      name: i18n.t('dividends.marketValue'),
    });
    fireEvent.click(header);
    expect(order()).toEqual(['BIG.L', 'SMALL.L', 'PART.L']);
    fireEvent.click(header);
    expect(order()).toEqual(['SMALL.L', 'BIG.L', 'PART.L']);
  });

  it('treats a ticker with one known and one unknown position as unknown, not a partial sum', async () => {
    const group = portfolio('all', [
      ['MIX.L', 'Mixed'],
      ['MIX.L', 'Mixed'],
      ['OK.L', 'Ok'],
    ]);
    // Unknown position first, then a known one: order must not matter.
    const values = [null, 500, 40];
    group.accounts[0].holdings = group.accounts[0].holdings.map((h, i) => ({
      ...h,
      market_value_gbp: values[i],
    }));
    groupMock.mockResolvedValue(group);
    dividendsMock.mockResolvedValue([]);
    renderPage();

    const ok = (await screen.findByText('OK.L')).closest('tr');
    expect(ok).toHaveTextContent('£40.00');
    const mixed = screen.getByText('MIX.L').closest('tr') as HTMLElement;
    expect(mixed).not.toHaveTextContent('£500.00');
    expect(mixed).not.toHaveTextContent('£');
  });

  it('exports the by-period and by-holding rows as shown', async () => {
    renderPage();
    await screen.findByTestId('dividends-total');

    fireEvent.click(
      screen.getByRole('button', { name: /Export CSV: .*by period/i })
    );
    const [periodCsv, periodName] = vi.mocked(downloadCsvText).mock.calls[0];
    expect(periodName).toMatch(/^dividends-by-period-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(periodCsv).toContain('"2020/21","1","£5.00"');

    fireEvent.click(
      screen.getByRole('button', { name: /Export CSV: .*by holding/i })
    );
    const holdingCsv = vi.mocked(downloadCsvText).mock.calls[1][0];
    const lines = holdingCsv.trim().split('\r\n');
    // Header plus one line per row on screen (PAY.L, NOPAY.L, unattributed).
    const rowsOnScreen = within(
      screen.getAllByRole('table')[1]
    ).getAllByRole('row');
    expect(lines).toHaveLength(rowsOnScreen.length);
    expect(holdingCsv).toContain('"PAY.L — Payer plc"');
    expect(holdingCsv).toContain('"£12.50"');
  });

  it('keeps the grouping in the URL and restores it on load', async () => {
    render(
      <MemoryRouter initialEntries={['/?dividendPeriod=year&x=1']}>
        <Dividends />
      </MemoryRouter>
    );
    await screen.findByTestId('dividends-total');
    expect(screen.getByRole('combobox')).toHaveValue('year');
    expect(screen.getByRole('cell', { name: '2020' })).toBeInTheDocument();
  });
});

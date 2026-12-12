import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTradingCosts } from '@/api';
import TradingCosts from '@/pages/TradingCosts';
import type {
  TariffReplay,
  TradingCostReport,
  TradingCostTotals,
} from '@/tradingCostTypes';
import { MemoryRouter } from 'react-router-dom';
import { fireEvent } from '@testing-library/react';
import { downloadCsvText } from '@/utils/downloadCsvText';

vi.mock('@/api', () => ({ getTradingCosts: vi.fn() }));
vi.mock('@/utils/downloadCsvText', () => ({ downloadCsvText: vi.fn() }));

const totals: TradingCostTotals = {
  trades: 2,
  trades_with_fees: 1,
  trades_without_fees: 1,
  trades_without_breakdown: 0,
  trades_without_consideration: 0,
  trades_with_unfit_breakdown: 0,
  trades_with_stamp_duty_recorded: 1,
  trades_with_fx_charge_recorded: 0,
  dealing_gbp: 10,
  stamp_duty_gbp: 5,
  fx_charge_gbp: null,
  total_gbp: 15,
  consideration_gbp: 1000,
  cost_pct: 1.5,
};

const replay: TariffReplay = {
  trades_total: 2,
  trades_priced: 0,
  total_gbp: null,
  compared_trades: 0,
  compared_replay_gbp: null,
  compared_recorded_gbp: null,
  difference_gbp: null,
  unpriced: { no_tariff_for_date: 2 },
  tariff_ids: [],
};

const report: TradingCostReport = {
  owner: 'demo',
  today: '2026-01-01',
  totals,
  bookkeeping_rows_excluded: 0,
  by_year: [{ year: '2025', ...totals }],
  by_account: [],
  account_charges_by_year: [],
  trades: [
    {
      date: '2025-01-02',
      account: 'isa',
      account_label: 'ISA',
      type: 'BUY',
      ticker: 'FAKE.L',
      name: null,
      consideration_gbp: 1000,
      dealing_gbp: null,
      stamp_duty_gbp: null,
      fx_charge_gbp: null,
      total_gbp: null,
      cost_pct: null,
      breakdown_ignored: false,
      own_tariff: {
        tariff_id: null,
        expected_gbp: null,
        difference_gbp: null,
        reason: 'platform_unknown',
      },
    },
  ],
  excluded_accounts: [],
  spread: { status: 'not_measured' },
  platforms: [
    {
      platform_id: 'acme',
      platform: 'Fictional Acme',
      dated: replay,
      current: {
        ...replay,
        trades_priced: 2,
        total_gbp: 20,
        unpriced: {},
        tariff_ids: ['acme-1'],
      },
      tariffs: [
        {
          id: 'acme-1',
          plan: null,
          account_types: ['ISA'],
          effective_from: '2025-06-01',
          effective_to: null,
          effective_from_basis: null,
          source_url: 'https://example.invalid/fictional-tariff',
          supporting_sources: [],
          as_of: '2025-06-01',
          verified_by: 'fictional',
          stale: true,
        },
      ],
      platform_fee: {
        annual_gbp: null,
        reason: 'holdings_unknown',
        unknown_holdings: ['FAKE.L'],
        tariff_ids: [],
      },
    },
  ],
  tariff_origin: 'bundled',
  stale_after_days: 180,
  not_covered: ['instrument_availability'],
};

const solo = [{ owner: 'demo', accounts: ['isa'] }];
const pair = [
  { owner: 'alex', accounts: ['isa'] },
  { owner: 'kid', accounts: ['isa'] },
];

describe('TradingCosts', () => {
  beforeEach(() => {
    vi.mocked(getTradingCosts).mockReset();
    vi.mocked(getTradingCosts).mockResolvedValue(report);
  });

  it('shows a skeleton status, not a bare loading line, while the report loads (#11704)', async () => {
    vi.mocked(getTradingCosts).mockReturnValue(new Promise(() => {}));
    const { container } = render(<TradingCosts owners={solo} />, { wrapper: MemoryRouter });

    expect(await screen.findAllByRole('status')).not.toHaveLength(0);
    expect(container.querySelector('.animate-pulse')).not.toBeNull();
  });

  it('shows unknown figures as unknown and spread as not measured', async () => {
    render(<TradingCosts owners={solo} />, { wrapper: MemoryRouter });
    expect(
      await screen.findByText(/leave out balancing or estimated rows/)
    ).toBeInTheDocument();

    const table = await screen.findByRole('region', { name: 'Trades' });
    const row = within(table).getByText('FAKE.L').closest('tr') as HTMLElement;
    expect(within(row).getAllByText('unknown').length).toBeGreaterThanOrEqual(
      5
    );
    expect(within(row).queryByText('£0.00')).not.toBeInTheDocument();
    expect(screen.getByText(/Spread: not measured/)).toBeInTheDocument();
    expect(
      screen.getByText(/Trades with no fee recorded \(cost unknown\): 1/)
    ).toBeInTheDocument();
    expect(getTradingCosts).toHaveBeenCalledWith('demo');
  });

  it('links each platform to its source with the date read, and flags old figures', async () => {
    render(<TradingCosts owners={solo} />, { wrapper: MemoryRouter });

    const section = await screen.findByRole('region', {
      name: 'The same trades under each tariff',
    });
    expect(
      within(section).getByRole('link', { name: 'Source' })
    ).toHaveAttribute('href', 'https://example.invalid/fictional-tariff');
    expect(
      within(section).getByRole('link', {
        name: 'Source (ISA, from 2025-06-01)',
      })
    ).toHaveAttribute('href', 'https://example.invalid/fictional-tariff');
    expect(
      within(section).getAllByText(/figures read on 2025-06-01/).length
    ).toBeGreaterThanOrEqual(2);
    expect(
      within(section).getAllByText(/may be out of date/).length
    ).toBeGreaterThanOrEqual(1);
    expect(
      within(section).getByText(/no sourced tariff for this date: 2/)
    ).toBeInTheDocument();
  });

  it('defaults to the whole household and sums every owner (#11690)', async () => {
    vi.mocked(getTradingCosts).mockImplementation(async (o: string) => ({
      ...report,
      owner: o,
      account_charges_last_12_months_gbp: 5,
      trades: [
        { ...report.trades[0], date: '2025-12-01', total_gbp: 15 },
        { ...report.trades[0], date: '2020-01-01', total_gbp: 99 },
        { ...report.trades[0], date: '2025-12-02', total_gbp: null },
      ],
    }));

    render(<TradingCosts owners={pair} />, { wrapper: MemoryRouter });

    expect(await screen.findByTestId('trading-costs-scope')).toHaveTextContent(
      'All account holders'
    );
    expect(getTradingCosts).toHaveBeenCalledWith('alex');
    expect(getTradingCosts).toHaveBeenCalledWith('kid');
    // 2 owners x (15 + 5 account charges) in the last 12 months; the unknown fee stays unknown, not 0.
    expect(screen.getByTestId('trading-costs-last12')).toHaveTextContent(
      '£40.00 (4 trades, 2 with no fee recorded'
    );
    expect(
      screen.getByText(/Trades in GBP accounts: 4/)
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: 'The same trades under each tariff' })
    ).not.toBeInTheDocument();
  });

  it("prefixes household account rows with the owner's display name (#11986)", async () => {
    vi.mocked(getTradingCosts).mockImplementation(async (o: string) => ({
      ...report,
      owner: o,
      by_account: [{ account: 'isa', account_label: 'Junior ISA', ...totals }],
    }));

    render(
      <TradingCosts
        owners={[{ ...pair[0], full_name: 'Alex Example' }, pair[1]]}
      />, { wrapper: MemoryRouter }
    );

    expect(
      await screen.findByText('Alex Example Junior ISA')
    ).toBeInTheDocument();
    // No name on record: the id is the fallback.
    expect(screen.getByText('kid Junior ISA')).toBeInTheDocument();
    // The link carries the owner's own account id, not the household row key.
    expect(
      screen.getByRole('link', { name: 'kid Junior ISA' })
    ).toHaveAttribute('href', '/accounts?owner=kid&account=isa');
  });

  it('groups thousands in the last-12-months fee total (#11988)', async () => {
    vi.mocked(getTradingCosts).mockResolvedValue({
      ...report,
      trades: [
        { ...report.trades[0], date: '2025-12-01', total_gbp: 1234.56 },
      ],
    });

    render(<TradingCosts owners={solo} />, { wrapper: MemoryRouter });

    expect(
      await screen.findByTestId('trading-costs-last12')
    ).toHaveTextContent('£1,234.56 (1 trades');
  });

  it('reports a failed load', async () => {
    vi.mocked(getTradingCosts).mockRejectedValue(new Error('boom'));

    render(<TradingCosts owners={solo} />, { wrapper: MemoryRouter });

    expect(await screen.findByRole('alert')).toHaveTextContent('boom');
  });

  it("covers only a group's members, labelling a lone member by owner", async () => {
    render(
      <TradingCosts owners={pair} members={['Kid']} groupName="Children" />, { wrapper: MemoryRouter }
    );

    // A one-member selection is that owner's report, tariff comparison included.
    expect(
      await screen.findByRole('region', {
        name: 'The same trades under each tariff',
      })
    ).toBeInTheDocument();
    expect(screen.getByTestId('trading-costs-scope')).toHaveTextContent('kid');
    expect(getTradingCosts).toHaveBeenCalledTimes(1);
    expect(getTradingCosts).toHaveBeenCalledWith('kid');
  });

  it('fetches the chosen owner only', async () => {
    render(<TradingCosts owners={pair} owner="alex" />, { wrapper: MemoryRouter });

    await screen.findByTestId('trading-costs-scope');
    expect(getTradingCosts).toHaveBeenCalledTimes(1);
    expect(getTradingCosts).toHaveBeenCalledWith('alex');
  });

  it('says so when no member of the group is a known owner', () => {
    render(<TradingCosts owners={pair} members={['gone']} />, { wrapper: MemoryRouter });

    expect(
      screen.getByText('No known account holders are in this selection.')
    ).toBeInTheDocument();
    expect(getTradingCosts).not.toHaveBeenCalled();
  });

  it('does not widen a group with no members to every owner', () => {
    render(<TradingCosts owners={pair} members={[]} />, { wrapper: MemoryRouter });

    expect(
      screen.getByText('No known account holders are in this selection.')
    ).toBeInTheDocument();
    expect(getTradingCosts).not.toHaveBeenCalled();
  });

  it('fetches nothing before any owner is known', () => {
    render(<TradingCosts owners={[]} />, { wrapper: MemoryRouter });

    expect(getTradingCosts).not.toHaveBeenCalled();
  });

  it('exports the trades and totals rows with the text the tables show', async () => {
    render(<TradingCosts owners={solo} />, { wrapper: MemoryRouter });
    fireEvent.click(await screen.findByRole('button', { name: /Export CSV: .*trades/i }));

    const [tradesCsv, tradesName] = vi.mocked(downloadCsvText).mock.calls[0];
    expect(tradesName).toMatch(/^trading-costs-trades-/);
    const tradeLines = tradesCsv.trim().split('\r\n');
    expect(tradeLines).toHaveLength(2);
    // Unknown stays unknown, never 0; consideration is the page's £1,000.00.
    expect(tradeLines[1]).toContain('"2025-01-02","ISA","BUY","FAKE.L","£1,000.00"');
    expect(tradeLines[1]).not.toContain('£0.00');

    fireEvent.click(screen.getByRole('button', { name: /Export CSV: What was recorded/i }));
    const totalsCsv = vi.mocked(downloadCsvText).mock.calls[1][0];
    expect(totalsCsv).toContain('"2025","2","1","£10.00","£5.00"');
  });
});

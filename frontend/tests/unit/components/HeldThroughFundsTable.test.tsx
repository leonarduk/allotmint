import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import * as api from '@/api';
import {
  HeldThroughFunds,
  HeldThroughFundsTable,
} from '@/components/HeldThroughFundsTable';
import { configContext, type ConfigContextValue } from '@/ConfigContext';
import type { InstrumentIndirectExposure } from '@/types';

vi.mock('@/api', () => ({
  getInstrumentIndirectExposure: vi.fn(),
  getGbpRate: vi.fn(),
}));
const mockGetExposure = vi.mocked(api.getInstrumentIndirectExposure);

const configWith = (relativeViewEnabled: boolean) =>
  ({
    relativeViewEnabled,
    tabs: {},
    theme: 'system',
    baseCurrency: 'GBP',
    reportingCurrency: 'GBP',
    refreshConfig: async () => {},
    setRelativeViewEnabled: () => {},
  }) as unknown as ConfigContextValue;

const exposure = (
  overrides: Partial<InstrumentIndirectExposure> = {}
): InstrumentIndirectExposure => ({
  ticker: 'GSK.L',
  direct_value_gbp: 300,
  indirect_value_gbp: 150,
  total_value_gbp: 450,
  funds: [
    {
      owner: 'alice',
      account: 'sipp',
      fund_ticker: 'UKEQ.L',
      fund_name: 'UK Equity ETF',
      holding_name: 'GSK PLC',
      matched_by: 'isin',
      weight_pct: 5,
      fund_value_gbp: 2000,
      exposure_gbp: 100,
      top_holdings_count: 10,
      top_holdings_weight_pct: 42,
      holdings_count: 100,
      as_of: '2026-10-31',
      source: 'justetf',
      source_url: 'https://example.com/ukeq',
    },
    {
      owner: 'alice',
      account: 'isa',
      fund_ticker: 'INC.L',
      fund_name: 'Income Trust',
      holding_name: 'GSK plc',
      matched_by: 'name',
      weight_pct: 2.5,
      fund_value_gbp: 2000,
      exposure_gbp: 50,
      top_holdings_count: 10,
      top_holdings_weight_pct: 38,
      holdings_count: null,
      as_of: '2026-09-30',
      source: 'manual',
      source_url: null,
    },
  ],
  ...overrides,
});

const renderTable = (data: InstrumentIndirectExposure, relative = false) =>
  render(
    <configContext.Provider value={configWith(relative)}>
      <MemoryRouter>
        <HeldThroughFundsTable data={data} />
      </MemoryRouter>
    </configContext.Provider>
  );

describe('HeldThroughFundsTable (#11476)', () => {
  it('lists each fund with its weight, fund value and implied exposure', () => {
    renderTable(exposure());

    const table = screen.getByRole('table', { name: 'Held through funds' });
    const rows = within(table).getAllByRole('row');
    // header + 2 funds + indirect total
    expect(rows).toHaveLength(4);
    expect(
      within(rows[1]).getByRole('link', { name: 'UKEQ.L' })
    ).toHaveAttribute('href', '/research/UKEQ.L');
    expect(rows[1]).toHaveTextContent('alice – sipp');
    expect(rows[1]).toHaveTextContent('5.00%');
    expect(rows[1]).toHaveTextContent('£2,000.00');
    expect(rows[1]).toHaveTextContent('£100.00');
    expect(rows[1]).toHaveTextContent('Data as of 2026-10-31');
    expect(
      within(rows[1]).getByRole('link', { name: 'justETF' })
    ).toHaveAttribute('href', 'https://example.com/ukeq');
    expect(rows[2]).toHaveTextContent('Manual (fund reports)');
    expect(
      screen.getByTestId('held-through-funds-indirect-total')
    ).toHaveTextContent('£150.00');
    expect(screen.getByTestId('held-through-funds-total')).toHaveTextContent(
      'Direct £300.00 + through funds £150.00 = £450.00'
    );
    expect(screen.getByTestId('held-through-funds-caveat')).toHaveTextContent(
      'published top holdings'
    );
  });

  it('says so when no fund holds the instrument, keeping the caveat', () => {
    renderTable(
      exposure({ funds: [], indirect_value_gbp: 0, total_value_gbp: 300 })
    );

    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText(/None of the funds you hold/)).toBeInTheDocument();
    expect(screen.getByTestId('held-through-funds-caveat')).toBeInTheDocument();
  });

  it('hides money under relative view and shows the through-funds share', () => {
    renderTable(exposure(), true);

    const section = screen.getByTestId('held-through-funds');
    expect(section).not.toHaveTextContent('£');
    expect(screen.getByTestId('held-through-funds-total')).toHaveTextContent(
      '33.3%'
    );
  });
});

describe('HeldThroughFunds (#11476)', () => {
  beforeEach(() => mockGetExposure.mockReset());

  it('loads the exposure for the ticker', async () => {
    mockGetExposure.mockResolvedValueOnce(exposure());

    render(
      <MemoryRouter>
        <HeldThroughFunds ticker="GSK.L" />
      </MemoryRouter>
    );

    expect(
      await screen.findByRole('table', { name: 'Held through funds' })
    ).toBeInTheDocument();
    expect(mockGetExposure).toHaveBeenCalledWith(
      'GSK.L',
      expect.any(AbortSignal)
    );
  });

  it('shows an error when loading fails', async () => {
    mockGetExposure.mockRejectedValueOnce(new Error('boom'));

    render(
      <MemoryRouter>
        <HeldThroughFunds ticker="GSK.L" />
      </MemoryRouter>
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load fund exposure: boom'
    );
  });

  it('explains a timeout and reloads on Retry (#11485)', async () => {
    const timeout = Object.assign(new Error('Request timed out after 30s'), {
      timeout: true,
    });
    mockGetExposure
      .mockRejectedValueOnce(timeout)
      .mockResolvedValueOnce(exposure());

    render(
      <MemoryRouter>
        <HeldThroughFunds ticker="GSK.L" />
      </MemoryRouter>
    );

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('taking longer than usual');
    expect(alert).not.toHaveTextContent('Request timed out');

    fireEvent.click(screen.getByTestId('held-through-funds-retry'));

    expect(
      await screen.findByRole('table', { name: 'Held through funds' })
    ).toBeInTheDocument();
    expect(mockGetExposure).toHaveBeenCalledTimes(2);
  });
});

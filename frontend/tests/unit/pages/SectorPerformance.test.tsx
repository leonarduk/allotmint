import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SectorPerformance from '@/pages/SectorPerformance';
import type { InstrumentSummary } from '@/types';

const { getGroupInstruments, getLiveQuotes } = vi.hoisted(() => ({
  getGroupInstruments: vi.fn(),
  getLiveQuotes: vi.fn(),
}));

vi.mock('@/api', () => ({ getGroupInstruments, getLiveQuotes }));
vi.mock('@/components/InstrumentTable', () => ({
  InstrumentTable: ({ rows }: { rows: InstrumentSummary[] }) => (
    <p data-testid="rows">
      {rows.map((r) => `${r.ticker}:${r.market_value_gbp}`).join(',')}
    </p>
  ),
}));

describe('SectorPerformance price basis (#12074)', () => {
  it('shows the stored values the Dashboard totals and polls no live quotes', async () => {
    getGroupInstruments.mockResolvedValue([
      { ticker: 'AAA.L', name: 'Alpha', units: 10, market_value_gbp: 100 },
    ]);
    render(<SectorPerformance />);

    expect(await screen.findByTestId('rows')).toHaveTextContent('AAA.L:100');
    expect(getLiveQuotes).not.toHaveBeenCalled();
  });
});

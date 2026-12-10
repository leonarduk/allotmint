import { render, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import SectorPerformance from '@/pages/SectorPerformance';
import { getGroupInstruments } from '@/api';

vi.mock('@/api', () => ({
  getGroupInstruments: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/components/InstrumentTable', () => ({
  InstrumentTable: () => <div />,
}));
vi.mock('@/hooks/useLiveQuotes', () => ({ useLiveQuotes: () => new Map() }));
vi.mock('@/lib/liveValuation', () => ({
  applyLiveQuotesToInstruments: <T,>(rows: T) => rows,
}));

describe('Performance by sector tab (#12003)', () => {
  it("asks for one owner's holdings when an owner is chosen", async () => {
    render(<SectorPerformance owner="alex" />);

    await waitFor(() =>
      expect(getGroupInstruments).toHaveBeenCalledWith('all', { owner: 'alex' })
    );
  });
});

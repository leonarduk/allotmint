import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RouteContext, type RouteContextValue } from '@/contexts/route';

const api = vi.hoisted(() => ({
  getAllowances: vi.fn(),
  getOwners: vi.fn(),
  getPortfolio: vi.fn(),
  harvestTax: vi.fn(),
}));

vi.mock('@/api', () => api);

import TaxTools from '@/pages/TaxTools';

const route: RouteContextValue = {
  mode: 'tax',
  setMode: vi.fn(),
  selectedOwner: 'steve',
  setSelectedOwner: vi.fn(),
  selectedGroup: '',
  setSelectedGroup: vi.fn(),
} as unknown as RouteContextValue;

const allowances = { pension: { used: 5000, limit: 60000, remaining: 55000 } };

function renderPage(plannedPension: unknown) {
  api.getAllowances.mockResolvedValue({
    owner: 'steve',
    tax_year: '2026/27',
    tax_year_end: '2027-04-05',
    days_left: 117,
    planned_pension: plannedPension,
    allowances,
  });
  return render(
    <MemoryRouter>
      <RouteContext.Provider value={route}>
        <TaxTools section="allowances" />
      </RouteContext.Provider>
    </MemoryRouter>,
  );
}

describe('Tax Tools pension plan (#11888)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getOwners.mockResolvedValue([{ owner: 'steve', accounts: ['sipp'] }]);
    api.getPortfolio.mockResolvedValue({ accounts: [] });
  });

  it('labels a plan taken from the Pension Forecast settings', async () => {
    renderPage({
      source: 'forecast',
      planned_to_date_gbp: 40000,
      planned_tax_year_gbp: 60000,
      recorded_gbp: 5000,
      carry_forward: 'not_checked',
    });
    const context = await screen.findByTestId('allowance-context');
    await waitFor(() =>
      expect(context.textContent).toContain('from your Pension Forecast settings'),
    );
    expect(context.textContent).toContain('£40,000');
    expect(context.textContent).toContain('£5,000');
    expect(context.textContent).toContain('Full-year plan: £60,000');
    expect(context.textContent).toContain('carry-forward');
  });

  it('keeps the saved schedule wording', async () => {
    renderPage({
      source: 'schedule',
      planned_to_date_gbp: 800,
      planned_tax_year_gbp: 1200,
      recorded_gbp: 800,
      carry_forward: 'not_checked',
    });
    const context = await screen.findByTestId('allowance-context');
    await waitFor(() => expect(context.textContent).toContain('saved schedule'));
    expect(context.textContent).not.toContain('Pension Forecast settings');
  });

  it('points to Pension Forecast when nothing is saved', async () => {
    renderPage(null);
    const link = await screen.findByRole('link', { name: 'Pension Forecast' });
    expect(link.getAttribute('href')).toBe('/pension/forecast');
  });

  it('says the plan could not be read, not a forecast figure', async () => {
    renderPage({ unreadable: true });
    const context = await screen.findByTestId('allowance-context');
    await waitFor(() => expect(context.textContent).toContain('could not be read'));
    expect(context.textContent).not.toContain('Pension Forecast settings');
    expect(context.textContent).not.toContain('NaN');
  });
});

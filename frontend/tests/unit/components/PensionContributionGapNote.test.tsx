import '@/setupTests';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ getAllowances: vi.fn() }));
vi.mock('@/api', () => api);

import PensionContributionGapNote from '@/components/PensionContributionGapNote';

const plan = (recorded: number | null, planned = 8000) => ({
  source: 'forecast',
  planned_to_date_gbp: planned,
  planned_tax_year_gbp: 12000,
  recorded_gbp: recorded,
  carry_forward: 'not_checked',
});

function renderNote(plannedPension: unknown, refreshKey = 0) {
  api.getAllowances.mockResolvedValue({ planned_pension: plannedPension });
  const note = (key: number) => (
    <MemoryRouter>
      <PensionContributionGapNote
        owner="alex"
        name="Alex"
        refreshKey={key}
        formatMoney={(value) => `GBP ${value}`}
      />
    </MemoryRouter>
  );
  const view = render(note(refreshKey));
  return { rerenderWith: (key: number) => view.rerender(note(key)) };
}

describe('PensionContributionGapNote (#12049)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows both figures and links to Tax & Cash on a material shortfall', async () => {
    renderNote(plan(100));
    const note = await screen.findByTestId('contribution-gap-note');
    expect(note.textContent).toContain('GBP 100');
    expect(note.textContent).toContain('GBP 8000');
    expect(screen.getByRole('link').getAttribute('href')).toBe(
      '/tax-tools?owner=alex'
    );
  });

  it.each([
    ['a small shortfall', plan(7500)],
    ['nothing planned yet', plan(0, 0)],
    ['no saved plan', null],
  ])('says nothing for %s', async (_label, plannedPension) => {
    renderNote(plannedPension);
    await waitFor(() => expect(api.getAllowances).toHaveBeenCalledWith('alex'));
    await Promise.resolve();
    expect(screen.queryByTestId('contribution-gap-note')).toBeNull();
  });

  it('says the comparison could not be made when the request fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.getAllowances.mockRejectedValue(new Error('503'));
    render(
      <MemoryRouter>
        <PensionContributionGapNote
          owner="alex"
          name="Alex"
          refreshKey={0}
          formatMoney={String}
        />
      </MemoryRouter>
    );
    const note = await screen.findByTestId('contribution-gap-note');
    expect(note.textContent).not.toContain('planned to date');
    warn.mockRestore();
  });

  it('compares again once new inputs are saved', async () => {
    const { rerenderWith } = renderNote(plan(100));
    await screen.findByTestId('contribution-gap-note');
    api.getAllowances.mockResolvedValue({ planned_pension: plan(8000) });
    rerenderWith(1);
    await waitFor(() =>
      expect(screen.queryByTestId('contribution-gap-note')).toBeNull()
    );
  });
});

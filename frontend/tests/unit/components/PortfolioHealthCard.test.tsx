import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockCheckPortfolioHealth = vi.hoisted(() => vi.fn());

vi.mock('@/api', async () => {
  const actual = await vi.importActual<typeof import('@/api')>('@/api');
  return { ...actual, checkPortfolioHealth: mockCheckPortfolioHealth };
});

import PortfolioHealthCard from '@/components/PortfolioHealthCard';
import en from '@/locales/en/translation.json';

// Moved from the Support page to Data Quality (#11625); these tests moved with it.
function renderCard() {
  return render(<PortfolioHealthCard />);
}

async function expandSection(title: string) {
  const heading = await screen.findByRole('heading', { name: title });
  const trigger = within(heading.parentElement as HTMLElement).getByLabelText(
    'Expand'
  );
  await act(async () => {
    await userEvent.click(trigger);
  });
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
});

describe('PortfolioHealthCard', () => {
  it('runs portfolio health check and shows findings', async () => {
    mockCheckPortfolioHealth.mockResolvedValue({
      findings: [{ level: 'warning', message: 'foo', suggestion: 'bar' }],
    });
    renderCard();
    await expandSection(en.support.health.title);
    const btn = await screen.findByRole('button', {
      name: en.support.health.run,
    });
    await act(async () => {
      await userEvent.click(btn);
    });
    expect(await screen.findByText('foo')).toBeInTheDocument();
    expect(screen.getByText('bar')).toBeInTheDocument();
  });

  it('shows error when health check fails', async () => {
    mockCheckPortfolioHealth.mockRejectedValueOnce(new Error('fail'));
    renderCard();
    await expandSection(en.support.health.title);
    const btn = await screen.findByRole('button', {
      name: en.support.health.run,
    });
    await act(async () => {
      await userEvent.click(btn);
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(en.support.health.error);
  });
});

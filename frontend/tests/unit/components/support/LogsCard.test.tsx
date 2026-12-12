import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import LogsCard from '@/components/support/LogsCard';

const SLOW = JSON.stringify({
  timestamp: '2026-12-12T10:00:00+00:00',
  level: 'WARNING',
  event: 'http.request_slow',
  path: '/prices',
  status: 200,
  duration_ms: 1234.5,
  message: 'slow one',
});
const OK = JSON.stringify({
  level: 'INFO',
  event: 'http.request_complete',
  path: '/ok',
  status: 200,
  message: 'fine',
});

vi.mock('@/api', () => ({
  getLogs: vi.fn(async () => [SLOW, OK, 'plain text line'].join('\n')),
}));

const writeText = vi.fn(async () => undefined);

describe('LogsCard table', () => {
  it('shows parsed columns, keeps plain lines, and filters slow requests', async () => {
    render(<LogsCard />);
    await waitFor(() =>
      expect(screen.getByText('/prices')).toBeInTheDocument()
    );
    expect(screen.getByText('1234.5')).toBeInTheDocument();
    expect(screen.getByText('plain text line')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /slow requests/i }));
    expect(screen.queryByText('/ok')).not.toBeInTheDocument();
    expect(screen.getByText('/prices')).toBeInTheDocument();

    fireEvent.click(screen.getByText('/prices'));
    expect(screen.getByText(SLOW)).toBeInTheDocument();
  });

  it('copies raw records of the filtered lines', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    render(<LogsCard />);
    await waitFor(() => expect(screen.getByText('/ok')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /slow requests/i }));
    fireEvent.click(screen.getByRole('button', { name: /copy shown lines/i }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(SLOW));
  });
});

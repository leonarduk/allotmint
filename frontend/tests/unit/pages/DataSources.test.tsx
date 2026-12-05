import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

const mockGetDataSources = vi.hoisted(() => vi.fn());

vi.mock('@/api', () => ({
  getDataSources: mockGetDataSources,
}));

import DataSources from '@/pages/DataSources';

const feed = {
  id: 'boe',
  name: 'Bank of England',
  supplies: 'Bank Rate and gilt yields',
  refreshed_by: 'Price refresh',
  action_path: '/bots',
  requires: null,
  configured: null,
  state: 'failing',
  disabled_reason: null,
  last_attempt: '2026-03-10T00:00:00+00:00',
  last_success: null,
  last_failure: '2026-03-10T00:00:00+00:00',
  last_error: 'ConnectionError: no route to host',
  consecutive_failures: 1,
  newest_data: '2026-03-01',
  cooldown_seconds: 0,
  quota_used: null,
  quota_limit: null,
  last_bot_run: null,
};

function renderPage() {
  return render(
    <MemoryRouter>
      <DataSources />
    </MemoryRouter>
  );
}

describe('DataSources page', () => {
  it('shows each feed with its state, last error and a link to act on it', async () => {
    mockGetDataSources.mockResolvedValue({
      generated_at: '2026-03-10T00:00:00+00:00',
      offline_mode: false,
      feeds: [
        feed,
        {
          ...feed,
          id: 'alphavantage-prices',
          name: 'Alpha Vantage prices',
          requires: 'ALPHA_VANTAGE_KEY',
          configured: false,
          state: 'not_configured',
          last_failure: null,
          consecutive_failures: 0,
        },
      ],
    });
    renderPage();

    expect(await screen.findByText('Bank of England')).toBeInTheDocument();
    expect(screen.getByText('Failing')).toBeInTheDocument();
    expect(
      screen.getByText('ConnectionError: no route to host')
    ).toBeInTheDocument();
    expect(screen.getByText('Not configured')).toBeInTheDocument();
    expect(screen.getByText('ALPHA_VANTAGE_KEY')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Bots' })[0]).toHaveAttribute(
      'href',
      '/bots'
    );
  });

  it('tells a non-admin they are not authorised', async () => {
    mockGetDataSources.mockRejectedValue(
      Object.assign(new Error('403'), { status: 403 })
    );
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'not authorised'
    );
  });
});

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as api from '@/api';
import { PropertyEquitySummary } from '@/components/PropertyEquitySummary';

vi.mock('@/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api')>()),
  getPropertySummary: vi.fn(),
}));

const line = {
  id: 'h1',
  name: 'Example House',
  ownership_pct: 50,
  value_gbp: 200000,
  value_date: '2026-11-01',
  mortgage_gbp: 75000,
  mortgage_date: '2026-11-01',
  net_gbp: 125000,
};
const summary = {
  properties: [line],
  value_gbp: 200000,
  mortgage_gbp: 75000,
  net_gbp: 125000,
  oldest_date: '2026-11-01',
};

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  vi.mocked(api.getPropertySummary).mockResolvedValue(summary);
});

const toggle = () =>
  screen.findByRole('checkbox', { name: /Include property/ });

describe('PropertyEquitySummary', () => {
  it('is off by default: it offers the toggle but adds no figure', async () => {
    render(
      <PropertyEquitySummary owners={['alice']} investmentsGbp={100000} />
    );
    expect(await toggle()).not.toBeChecked();
    expect(
      screen.queryByTestId('total-worth-with-property')
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Property value')).not.toBeInTheDocument();
  });

  it('adds net property to investments and shows the breakdown when on, and remembers it', async () => {
    const user = userEvent.setup();
    const first = render(
      <PropertyEquitySummary owners={['alice']} investmentsGbp={100000} />
    );
    await user.click(await toggle());

    expect(screen.getByTestId('total-worth-with-property')).toHaveTextContent(
      '£225,000.00'
    );
    expect(screen.getByText('Investments').nextSibling).toHaveTextContent(
      '£100,000.00'
    );
    expect(screen.getByText('Property value').nextSibling).toHaveTextContent(
      '£200,000.00'
    );
    expect(screen.getByText('Mortgage owed').nextSibling).toHaveTextContent(
      '-£75,000.00'
    );
    expect(
      screen.getByText('Property less mortgage').nextSibling
    ).toHaveTextContent('£125,000.00');
    expect(
      screen.getByText(
        /Example House: 50% share, value £200,000.00 as of 2026-11-01/
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Oldest mortgage balance as of 2026-11-01/)
    ).toBeInTheDocument();
    expect(window.localStorage.getItem('includePropertyInTotalWorth')).toBe(
      'true'
    );

    first.unmount();
    render(
      <PropertyEquitySummary owners={['alice']} investmentsGbp={100000} />
    );
    expect(await toggle()).toBeChecked();
  });

  it('asks for the owners in scope', async () => {
    render(
      <PropertyEquitySummary owners={['bob', 'alice']} investmentsGbp={0} />
    );
    await waitFor(() =>
      expect(api.getPropertySummary).toHaveBeenCalledWith(['alice', 'bob'])
    );
  });

  it('shows negative equity rather than hiding it', async () => {
    window.localStorage.setItem('includePropertyInTotalWorth', 'true');
    vi.mocked(api.getPropertySummary).mockResolvedValue({
      ...summary,
      value_gbp: 100000,
      mortgage_gbp: 130000,
      net_gbp: -30000,
    });
    render(<PropertyEquitySummary owners={['alice']} investmentsGbp={50000} />);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'mortgage owed is more than the property is worth'
    );
    expect(screen.getByTestId('total-worth-with-property')).toHaveTextContent(
      '£20,000.00'
    );
  });

  it('calls out a figure that is more than six months old', async () => {
    window.localStorage.setItem('includePropertyInTotalWorth', 'true');
    vi.mocked(api.getPropertySummary).mockResolvedValue({
      ...summary,
      properties: [{ ...line, value_date: '2020-01-01' }],
    });
    render(<PropertyEquitySummary owners={['alice']} investmentsGbp={0} />);
    expect(
      await screen.findByText('Figure is more than six months old.')
    ).toBeInTheDocument();
    expect(screen.getByText(/as of 2020-01-01/)).toBeInTheDocument();
  });

  it('renders nothing when there is no property, or the request fails', async () => {
    vi.mocked(api.getPropertySummary).mockResolvedValue({
      properties: [],
      value_gbp: 0,
      mortgage_gbp: 0,
      net_gbp: 0,
      oldest_date: null,
    });
    const none = render(
      <PropertyEquitySummary owners={['alice']} investmentsGbp={1} />
    );
    await waitFor(() => expect(api.getPropertySummary).toHaveBeenCalled());
    expect(none.container).toBeEmptyDOMElement();
    none.unmount();

    vi.mocked(api.getPropertySummary).mockRejectedValue(new Error('boom'));
    const failed = render(
      <PropertyEquitySummary owners={['alice']} investmentsGbp={1} />
    );
    await waitFor(() =>
      expect(api.getPropertySummary).toHaveBeenCalledTimes(2)
    );
    expect(failed.container).toBeEmptyDOMElement();
  });
});

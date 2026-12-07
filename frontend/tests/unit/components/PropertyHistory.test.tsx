import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PropertyCard } from '@/components/PropertyCard';
import { PropertyEquitySummary } from '@/components/PropertyEquitySummary';
import { StepSparkline } from '@/components/StepSparkline';

const api = vi.hoisted(() => ({
  getProperty: vi.fn(),
  getOwners: vi.fn(),
  createProperty: vi.fn(),
  updateProperty: vi.fn(),
  deleteProperty: vi.fn(),
  recordPropertyValuation: vi.fn(),
  recordMortgageBalance: vi.fn(),
  getPropertySummary: vi.fn(),
  getPropertyHistory: vi.fn(),
}));
vi.mock('@/api', () => api);
vi.mock('@/hooks/useDemoReadOnly', () => ({
  useDemoReadOnly: () => ({ demoReadOnly: false, reason: () => undefined }),
}));

const HOUSE = {
  id: 'h1',
  name: 'Example House',
  value_gbp: 410000,
  value_date: '2026-12-01',
  owners: [{ owner: 'alice', percent: 100 }],
  valuations: [
    { date: '2020-01-15', value_gbp: 300000 },
    { date: '2026-12-01', value_gbp: 410000 },
  ],
  mortgages: [
    {
      id: 'm1',
      lender: 'Example Bank',
      balance_gbp: 148000,
      balance_date: '2026-12-01',
      interest_rate_pct: 4.5,
      rate_type: 'variable',
      remaining_months: 240,
      repayment_type: 'repayment',
      monthly_payment_gbp: 900,
      overpayment_monthly_gbp: 0,
      liable: [{ owner: 'alice', percent: 100 }],
      balances: [
        { date: '2026-06-01', balance_gbp: 150000 },
        { date: '2026-12-01', balance_gbp: 148000 },
      ],
    },
  ],
};

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  api.getProperty.mockResolvedValue({ properties: [HOUSE], writable: true });
  api.getOwners.mockResolvedValue([{ owner: 'alice' }]);
});

describe('StepSparkline', () => {
  it('draws horizontal-then-vertical steps and nothing for one point', () => {
    const { container, rerender } = render(
      <StepSparkline
        label="trend"
        points={[
          { date: '2020-01-01', value: 1 },
          { date: '2021-01-01', value: 2 },
        ]}
      />
    );
    const d = container.querySelector('path')!.getAttribute('d')!;
    expect(d).toMatch(/^M[\d.]+,[\d.]+ H[\d.]+ V[\d.]+ H[\d.]+$/);
    rerender(
      <StepSparkline
        label="trend"
        points={[{ date: '2020-01-01', value: 1 }]}
      />
    );
    expect(screen.queryByRole('img')).toBeNull();
  });
});

async function openCard() {
  render(<PropertyCard />);
  fireEvent.click(
    await screen.findByRole('button', { name: /Property and mortgages/ })
  );
}

describe('PropertyCard history', () => {
  it('records a new value then reloads', async () => {
    api.recordPropertyValuation.mockResolvedValue(HOUSE);
    await openCard();
    fireEvent.click(
      await screen.findByRole('button', { name: /Update value Example House/ })
    );
    const form = screen.getByRole('form', { name: 'Update value' });
    fireEvent.change(form.querySelector('input[type=number]')!, {
      target: { value: '420000' },
    });
    fireEvent.change(form.querySelector('input[type=date]')!, {
      target: { value: '2027-01-02' },
    });
    fireEvent.submit(form);
    await waitFor(() =>
      expect(api.recordPropertyValuation).toHaveBeenCalledWith(
        'h1',
        '2027-01-02',
        420000
      )
    );
    await waitFor(() => expect(api.getProperty).toHaveBeenCalledTimes(2));
  });

  it('records a mortgage balance and shows the history list', async () => {
    api.recordMortgageBalance.mockResolvedValue(HOUSE);
    await openCard();
    expect(await screen.findByText(/2020-01-15.*£300,000/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: /Update balance Example Bank/ })
    );
    const form = screen.getByRole('form', { name: 'Update balance' });
    fireEvent.change(form.querySelector('input[type=number]')!, {
      target: { value: '145000' },
    });
    fireEvent.submit(form);
    await waitFor(() =>
      expect(api.recordMortgageBalance).toHaveBeenCalledWith(
        'h1',
        'm1',
        expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        145000
      )
    );
  });

  it('shows a save failure', async () => {
    api.recordPropertyValuation.mockRejectedValue(new Error('nope'));
    await openCard();
    fireEvent.click(
      await screen.findByRole('button', { name: /Update value Example House/ })
    );
    fireEvent.submit(screen.getByRole('form', { name: 'Update value' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('nope');
  });

  it('keeps mortgage ids when editing so balance history survives', async () => {
    api.updateProperty.mockResolvedValue(HOUSE);
    await openCard();
    fireEvent.click(
      await screen.findByRole('button', { name: /^Edit Example House/ })
    );
    fireEvent.submit(screen.getByRole('form', { name: /Example House/ }));
    await waitFor(() => expect(api.updateProperty).toHaveBeenCalled());
    expect(api.updateProperty.mock.calls[0][1].mortgages[0].id).toBe('m1');
  });
});

describe('PropertyEquitySummary history', () => {
  const SUMMARY = {
    properties: [
      {
        id: 'h1',
        name: 'Example House',
        ownership_pct: 100,
        value_gbp: 410000,
        value_date: '2026-12-01',
        mortgage_gbp: 148000,
        mortgage_date: '2026-12-01',
        net_gbp: 262000,
      },
    ],
    value_gbp: 410000,
    mortgage_gbp: 148000,
    net_gbp: 262000,
    oldest_date: '2026-12-01',
  };
  const SERIES = [
    { date: '2020-01-15', value_gbp: 300000, mortgage_gbp: 0, net_gbp: 300000 },
    {
      date: '2026-12-01',
      value_gbp: 410000,
      mortgage_gbp: 148000,
      net_gbp: 262000,
    },
  ];

  it('fetches and shows the series only when the toggle is on', async () => {
    api.getPropertySummary.mockResolvedValue(SUMMARY);
    api.getPropertyHistory.mockResolvedValue({ series: SERIES });
    render(
      <PropertyEquitySummary owners={['alice']} investmentsGbp={100000} />
    );
    const toggle = await screen.findByRole('checkbox');
    expect(api.getPropertyHistory).not.toHaveBeenCalled();
    expect(screen.queryByTestId('property-worth-history')).toBeNull();
    fireEvent.click(toggle);
    const view = await screen.findByTestId('property-worth-history');
    expect(view).toHaveTextContent('2020-01-15: net £300,000');
    expect(api.getPropertyHistory).toHaveBeenCalledWith(['alice']);
    // The headline total still uses the latest figures.
    expect(screen.getByTestId('total-worth-with-property')).toHaveTextContent(
      '£362,000'
    );
  });

  it('leaves the chart out when history cannot be loaded', async () => {
    window.localStorage.setItem('includePropertyInTotalWorth', 'true');
    api.getPropertySummary.mockResolvedValue(SUMMARY);
    api.getPropertyHistory.mockRejectedValue(new Error('x'));
    render(
      <PropertyEquitySummary owners={['alice']} investmentsGbp={100000} />
    );
    expect(await screen.findByTestId('total-worth-with-property')).toBeTruthy();
    await waitFor(() => expect(api.getPropertyHistory).toHaveBeenCalled());
    expect(screen.queryByTestId('property-worth-history')).toBeNull();
  });
});

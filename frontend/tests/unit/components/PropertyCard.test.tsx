import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as api from '@/api';
import { PropertyCard } from '@/components/PropertyCard';

vi.mock('@/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api')>()),
  getProperty: vi.fn(),
  createProperty: vi.fn(),
  updateProperty: vi.fn(),
  deleteProperty: vi.fn(),
  getOwners: vi.fn(),
}));

const house = {
  id: 'h1',
  name: 'Example House',
  value_gbp: 400000,
  value_date: '2026-11-01',
  owners: [
    { owner: 'alice', percent: 50 },
    { owner: 'bob', percent: 50 },
  ],
  mortgages: [
    {
      id: 'm1',
      lender: 'Example Bank',
      balance_gbp: 150000,
      balance_date: '2026-11-01',
      interest_rate_pct: 4.5,
      rate_type: 'fixed' as const,
      remaining_months: 240,
      repayment_type: 'repayment' as const,
      monthly_payment_gbp: 900,
      overpayment_monthly_gbp: 0,
      liable: [
        { owner: 'alice', percent: 50 },
        { owner: 'bob', percent: 50 },
      ],
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getOwners).mockResolvedValue([
    { owner: 'alice', accounts: [] },
    { owner: 'bob', accounts: [] },
  ] as never);
  vi.mocked(api.getProperty).mockResolvedValue({
    properties: [],
    writable: true,
  });
  vi.mocked(api.createProperty).mockResolvedValue(house);
  vi.mocked(api.updateProperty).mockResolvedValue(house);
  vi.mocked(api.deleteProperty).mockResolvedValue({
    status: 'deleted',
    id: 'h1',
  });
});

async function openPanel(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole('button', { name: /Property and mortgages/ })
  );
}

describe('PropertyCard', () => {
  it('lists a property with its mortgage, owners and as-of date', async () => {
    vi.mocked(api.getProperty).mockResolvedValue({
      properties: [house],
      writable: true,
    });
    render(<PropertyCard />);
    await openPanel(userEvent.setup());

    expect(await screen.findByText('Example House')).toBeInTheDocument();
    expect(screen.getByRole('listitem')).toHaveTextContent(
      '£400,000.00 · as of 2026-11-01'
    );
    expect(
      screen.getByText(/Example Bank: £150,000.00 as of 2026-11-01, 4.5% Fixed/)
    ).toBeInTheDocument();
    expect(
      screen.getByText('Value minus mortgages: £250,000.00')
    ).toBeInTheDocument();
  });

  it('adds a sole-owner property with no mortgage', async () => {
    const user = userEvent.setup();
    render(<PropertyCard />);
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '+ Add property' })
      ).toBeEnabled()
    );
    await user.click(screen.getByRole('button', { name: '+ Add property' }));

    const form = screen.getByRole('form', { name: 'Add property' });
    await user.type(
      within(form).getByLabelText('Name or address'),
      'Example House'
    );
    await user.type(within(form).getByLabelText('Current value (£)'), '400000');
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.createProperty).toHaveBeenCalled());
    const sent = vi.mocked(api.createProperty).mock.calls[0][0];
    expect(sent).toMatchObject({
      name: 'Example House',
      value_gbp: 400000,
      owners: [{ owner: 'alice', percent: 100 }],
      mortgages: [],
    });
  });

  it('refuses a split that does not add up to 100 without calling the API', async () => {
    vi.mocked(api.getProperty).mockResolvedValue({
      properties: [house],
      writable: true,
    });
    const user = userEvent.setup();
    render(<PropertyCard />);
    await openPanel(user);
    await user.click(
      await screen.findByRole('button', { name: 'Edit Example House' })
    );

    const form = screen.getByRole('form', { name: 'Edit Example House' });
    const pct = within(form).getByLabelText('Ownership split: alice %');
    await user.clear(pct);
    await user.type(pct, '70');
    expect(within(form).getAllByRole('status')[0]).toHaveTextContent(
      'Total: 120%'
    );
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'Each split must add up to 100%.'
    );
    expect(api.updateProperty).not.toHaveBeenCalled();
  });

  it("shows the server's message when a save fails", async () => {
    vi.mocked(api.createProperty).mockRejectedValue(
      new Error('Unknown owner: mallory')
    );
    const user = userEvent.setup();
    render(<PropertyCard />);
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '+ Add property' })
      ).toBeEnabled()
    );
    await user.click(screen.getByRole('button', { name: '+ Add property' }));
    const form = screen.getByRole('form', { name: 'Add property' });
    await user.type(within(form).getByLabelText('Name or address'), 'X');
    await user.type(within(form).getByLabelText('Current value (£)'), '1');
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'Not saved: Unknown owner: mallory'
    );
  });

  it('removes a property after confirmation', async () => {
    vi.mocked(api.getProperty).mockResolvedValue({
      properties: [house],
      writable: true,
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const user = userEvent.setup();
    render(<PropertyCard />);
    await openPanel(user);
    await user.click(
      await screen.findByRole('button', { name: 'Remove Example House' })
    );
    await waitFor(() => expect(api.deleteProperty).toHaveBeenCalledWith('h1'));
  });

  it('disables changes and says so when the dataset is read-only', async () => {
    vi.mocked(api.getProperty).mockResolvedValue({
      properties: [house],
      writable: false,
    });
    render(<PropertyCard />);
    await openPanel(userEvent.setup());
    expect(await screen.findByText(/dataset is read-only/)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Edit Example House' })
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: '+ Add property' })
    ).toBeDisabled();
  });
});

import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createAccount, updateAccount } from '@/api';
import { AddAccountForm } from '@/components/AddAccountForm';
import { EditAccountForm } from '@/components/EditAccountForm';
import { computePortfolioTotals } from '@/components/PortfolioSummary';
import type { Account } from '@/types';

vi.mock('@/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api')>()),
  createAccount: vi.fn(),
  updateAccount: vi.fn(),
  getProviders: vi.fn().mockResolvedValue({ providers: [] }),
}));

const account = (accountType: string, extra: Partial<Account> = {}): Account => ({
  owner: 'alice',
  account_type: accountType,
  currency: 'GBP',
  value_estimate_gbp: 0,
  holdings: [],
  ...extra,
});

const dollars = account('savings', {
  currency: 'USD',
  holdings: [{ ticker: 'CASH.USD', name: 'Cash (USD)', units: 250 }],
});

function renderEdit(target: Account) {
  render(
    <EditAccountForm owner="alice" accounts={[target]} onSaved={vi.fn()} onCancel={vi.fn()} />
  );
}

const currency = () => screen.getByLabelText('Currency');
const save = () => screen.getByRole('button', { name: /^save$/i });

describe('account currency (#11662)', () => {
  beforeEach(() => {
    vi.mocked(createAccount).mockReset();
    vi.mocked(createAccount).mockResolvedValue({ status: 'created', owner: 'alice', account: 'sipp', currency: 'EUR' });
    vi.mocked(updateAccount).mockReset();
    vi.mocked(updateAccount).mockResolvedValue({ status: 'updated', owner: 'alice', account: 'savings' });
  });

  it('creates an account in the chosen currency, GBP unless changed', async () => {
    render(<AddAccountForm owner="alice" onCreated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/account type/i), { target: { value: 'sipp' } });
    expect(currency()).toHaveValue('GBP');

    fireEvent.change(currency(), { target: { value: 'EUR' } });
    fireEvent.click(screen.getByRole('button', { name: /add account/i }));

    await waitFor(() => expect(createAccount).toHaveBeenCalled());
    expect(vi.mocked(createAccount).mock.calls[0][0]).toMatchObject({ currency: 'EUR' });
  });

  it('holds a new ISA in sterling whatever was chosen before', async () => {
    render(<AddAccountForm owner="alice" onCreated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/account type/i), { target: { value: 'sipp' } });
    fireEvent.change(currency(), { target: { value: 'USD' } });
    fireEvent.change(screen.getByLabelText(/account type/i), { target: { value: 'isa' } });

    expect(currency()).toBeDisabled();
    expect(currency()).toHaveValue('GBP');
    fireEvent.click(screen.getByRole('button', { name: /add account/i }));

    await waitFor(() => expect(createAccount).toHaveBeenCalled());
    expect(vi.mocked(createAccount).mock.calls[0][0]).toMatchObject({ currency: 'GBP' });
  });

  it('changes an empty account and sends its cash balance', async () => {
    renderEdit(account('savings'));
    expect(screen.queryByLabelText(/cash balance/i)).not.toBeInTheDocument();

    fireEvent.change(currency(), { target: { value: 'USD' } });
    fireEvent.change(screen.getByLabelText('Cash balance (USD)'), { target: { value: '1000' } });
    fireEvent.click(save());

    await waitFor(() => expect(updateAccount).toHaveBeenCalled());
    expect(updateAccount).toHaveBeenCalledWith('alice', 'savings', { currency: 'USD', cash_balance: 1000 });
  });

  it('locks the currency of an account with holdings and updates only its balance', async () => {
    renderEdit(dollars);

    expect(currency()).toBeDisabled();
    expect(screen.getByLabelText('Cash balance (USD)')).toHaveValue(250);
    expect(save()).toBeDisabled();
    expect(screen.queryByRole('button', { name: /generate interest/i })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Cash balance (USD)'), { target: { value: '' } });
    fireEvent.click(save());

    await waitFor(() => expect(updateAccount).toHaveBeenCalled());
    expect(updateAccount).toHaveBeenCalledWith('alice', 'savings', { cash_balance: 0 });
  });

  it('refuses a negative balance', () => {
    renderEdit(dollars);

    fireEvent.change(screen.getByLabelText('Cash balance (USD)'), { target: { value: '-1' } });

    expect(save()).toBeDisabled();
  });

  it('keeps an ISA in sterling', () => {
    renderEdit(account('isa'));

    expect(currency()).toBeDisabled();
    expect(screen.getByText(/cash held in an ISA to be in sterling/i)).toBeInTheDocument();
  });

  it('explains a refused change', async () => {
    vi.mocked(updateAccount).mockRejectedValue(Object.assign(new Error('HTTP 409'), { status: 409 }));
    renderEdit(account('savings'));

    fireEvent.change(currency(), { target: { value: 'EUR' } });
    fireEvent.click(save());

    expect(await screen.findByRole('alert')).toHaveTextContent(/can't be changed/i);
  });

  it('leaves dollars with no rate out of portfolio totals', () => {
    const unvalued = account('savings', {
      currency: 'USD',
      holdings: [{ ticker: 'CASH.USD', name: 'Cash (USD)', units: 250, market_value_gbp: null, fx_rate_source: 'missing' }],
    });
    const sterling = account('current', {
      value_estimate_gbp: 100,
      holdings: [{ ticker: 'CASH.GBP', name: 'Cash (GBP)', units: 100, market_value_gbp: 100 }],
    });

    expect(computePortfolioTotals([unvalued, sterling])).toMatchObject({ totalValue: 100, totalCash: 100, totalStockValue: 0 });
  });
});

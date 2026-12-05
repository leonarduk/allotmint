import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EditAccountForm } from '@/components/EditAccountForm';
import { generateAccountInterest, updateAccount } from '@/api';
import type { Account } from '@/types';

vi.mock('@/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api')>()),
  updateAccount: vi.fn(),
  generateAccountInterest: vi.fn(),
}));

const account = (
  accountType: string,
  extra: Partial<Account> = {}
): Account => ({
  owner: 'alice',
  account_type: accountType,
  currency: 'GBP',
  value_estimate_gbp: 0,
  holdings: [],
  ...extra,
});

const accounts = [
  account('ISA', { interest_rate: '4.25', interest_day: '5' }),
  account('ISA-2', { display_name: 'Rainy day', isa_kind: 'cash' }),
  account('SIPP'),
];

function renderForm(defaultAccount?: string) {
  const onSaved = vi.fn();
  render(
    <EditAccountForm
      owner="alice"
      accounts={accounts}
      defaultAccount={defaultAccount}
      onSaved={onSaved}
      onCancel={vi.fn()}
    />
  );
  return onSaved;
}

const save = () => screen.getByRole('button', { name: /save/i });
const nameField = () => screen.getByLabelText(/name \(optional\)/i);

describe('editing an existing account (#11559)', () => {
  beforeEach(() => {
    vi.mocked(updateAccount).mockReset();
    vi.mocked(updateAccount).mockResolvedValue({
      status: 'updated',
      owner: 'alice',
      account: 'isa',
    });
  });

  it('gives a legacy ISA a kind and a name', async () => {
    const onSaved = renderForm();
    expect(screen.getByLabelText(/isa kind/i)).toHaveValue('');
    expect(save()).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/isa kind/i), {
      target: { value: 'cash' },
    });
    fireEvent.change(nameField(), { target: { value: '  Old saver ' } });
    fireEvent.click(save());

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(updateAccount).toHaveBeenCalledWith('alice', 'ISA', {
      isa_kind: 'cash',
      display_name: 'Old saver',
    });
  });

  it('starts from the selected account and sends only what changed', async () => {
    renderForm('ISA-2');
    expect(screen.getByLabelText(/isa kind/i)).toHaveValue('cash');
    expect(nameField()).toHaveValue('Rainy day');

    fireEvent.change(nameField(), { target: { value: 'Rainy day 2' } });
    fireEvent.click(save());

    await waitFor(() => expect(updateAccount).toHaveBeenCalled());
    expect(updateAccount).toHaveBeenCalledWith('alice', 'ISA-2', {
      display_name: 'Rainy day 2',
    });
  });

  it('keeps a cash ISA on the cash kind (#11615)', () => {
    renderForm('ISA-2');

    const kind = screen.getByLabelText(/isa kind/i);
    expect(kind).toBeDisabled();
    expect(screen.getByRole('option', { name: /cash/i })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /stocks/i })).not.toBeInTheDocument();
    expect(screen.getByText(/A cash ISA accepts cash transactions only/)).toBeInTheDocument();
  });

  it('offers no ISA kind for other accounts', () => {
    renderForm();

    fireEvent.change(screen.getByLabelText(/^account$/i), {
      target: { value: 'SIPP' },
    });

    expect(screen.queryByLabelText(/isa kind/i)).not.toBeInTheDocument();
  });

  it('explains that the name is taken', async () => {
    vi.mocked(updateAccount).mockRejectedValue(
      Object.assign(new Error('HTTP 422'), { status: 422 })
    );
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onSaved = renderForm();

    fireEvent.change(nameField(), { target: { value: 'Rainy day' } });
    fireEvent.click(save());

    expect(
      await screen.findByText(/already has that name/i)
    ).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    log.mockRestore();
  });
});

describe('interest on an account (#11617)', () => {
  beforeEach(() => {
    vi.mocked(updateAccount).mockReset();
    vi.mocked(generateAccountInterest).mockReset();
    vi.mocked(updateAccount).mockResolvedValue({
      status: 'updated',
      owner: 'alice',
      account: 'isa',
    });
  });

  it('sends the interest rate it was given', async () => {
    renderForm();

    fireEvent.change(screen.getByLabelText(/interest rate/i), {
      target: { value: '5.5' },
    });
    fireEvent.click(save());

    await waitFor(() => expect(updateAccount).toHaveBeenCalled());
    expect(updateAccount).toHaveBeenCalledWith('alice', 'ISA', { interest_rate: 5.5 });
  });

  it('clears the rate when the box is emptied', async () => {
    renderForm();

    fireEvent.change(screen.getByLabelText(/interest rate/i), {
      target: { value: '' },
    });
    fireEvent.click(save());

    await waitFor(() => expect(updateAccount).toHaveBeenCalled());
    expect(updateAccount).toHaveBeenCalledWith('alice', 'ISA', { interest_rate: null });
  });

  it('books interest at the rate in the form and reports it', async () => {
    vi.mocked(generateAccountInterest).mockResolvedValue({
      status: 'booked',
      owner: 'alice',
      account: 'ISA',
      period: '2026-12',
      period_start: '2026-11-05',
      period_end: '2026-12-05',
      days: 30,
      rate_pct: 4.25,
      balance_minor: 100000,
      amount_minor: 349,
      transaction_id: 'alice:ISA:3',
    });
    const onSaved = renderForm();

    fireEvent.click(screen.getByRole('button', { name: /generate interest/i }));

    expect(await screen.findByText(/GBP 3.49 for 2026-12/)).toBeInTheDocument();
    expect(generateAccountInterest).toHaveBeenCalledWith('alice', 'ISA', { rate: 4.25 });
    // The form stays open so the result can be read; closing it refreshes.
    expect(onSaved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(onSaved).toHaveBeenCalled();
  });

  it('refuses a rate outside the allowed range', () => {
    renderForm();

    fireEvent.change(screen.getByLabelText(/interest rate/i), {
      target: { value: '30' },
    });

    expect(save()).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(/between 0 and 25/i);
  });
});

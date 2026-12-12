import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getSetupStatus: vi.fn(),
  createOwner: vi.fn(),
  createAccount: vi.fn(),
}));
vi.mock('../../../src/api', () => api);

import { SetupGate } from '../../../src/components/SetupGate';
import { ownerSlug } from '../../../src/utils/ownerSlug';

const renderGate = () =>
  render(
    <SetupGate>
      <div>the app</div>
    </SetupGate>
  );

describe('SetupGate', () => {
  afterEach(cleanup);

  beforeEach(() => {
    vi.clearAllMocks();
    api.createOwner.mockResolvedValue({});
    api.createAccount.mockResolvedValue({});
  });

  it('renders the app when setup is not needed', async () => {
    api.getSetupStatus.mockResolvedValue({
      packaged: false,
      needs_setup: false,
    });
    renderGate();
    expect(await screen.findByText('the app')).toBeInTheDocument();
  });

  it('fails open when the status call errors', async () => {
    api.getSetupStatus.mockRejectedValue(new Error('HTTP 404'));
    renderGate();
    expect(await screen.findByText('the app')).toBeInTheDocument();
  });

  it('blocks the app until an owner and account are created', async () => {
    api.getSetupStatus
      .mockResolvedValueOnce({ packaged: true, needs_setup: true, owner: null })
      .mockResolvedValueOnce({ packaged: true, needs_setup: false });
    renderGate();

    await userEvent.type(
      await screen.findByLabelText('Your name'),
      'Ada Lovelace'
    );
    expect(screen.queryByText('the app')).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: 'Create account' })
    );

    await waitFor(() =>
      expect(screen.getByText('the app')).toBeInTheDocument()
    );
    expect(api.createOwner).toHaveBeenCalledWith({
      owner: 'ada-lovelace',
      full_name: 'Ada Lovelace',
    });
    expect(api.createAccount).toHaveBeenCalledWith({
      owner: 'ada-lovelace',
      account_type: 'isa',
      currency: 'GBP',
    });
  });

  it('requires a name', async () => {
    api.getSetupStatus.mockResolvedValue({
      packaged: true,
      needs_setup: true,
      owner: null,
    });
    renderGate();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Create account' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Please enter your name.'
    );
    expect(api.createOwner).not.toHaveBeenCalled();
  });

  it('resumes with an existing owner without re-creating it', async () => {
    api.getSetupStatus
      .mockResolvedValueOnce({
        packaged: true,
        needs_setup: true,
        owner: 'ada',
        full_name: 'Ada',
      })
      .mockResolvedValueOnce({ packaged: true, needs_setup: false });
    renderGate();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Create account' })
    );
    await screen.findByText('the app');
    expect(api.createOwner).not.toHaveBeenCalled();
    expect(api.createAccount).toHaveBeenCalledWith(
      expect.objectContaining({ owner: 'ada' })
    );
  });

  it('shows the error and stays on setup when creation fails', async () => {
    api.getSetupStatus.mockResolvedValue({
      packaged: true,
      needs_setup: true,
      owner: null,
    });
    api.createOwner.mockRejectedValue(new Error('Owner already exists'));
    renderGate();
    await userEvent.type(await screen.findByLabelText('Your name'), 'Ada');
    await userEvent.click(
      screen.getByRole('button', { name: 'Create account' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Owner already exists'
    );
    expect(screen.queryByText('the app')).not.toBeInTheDocument();
  });
});

describe('SetupGate retry', () => {
  afterEach(cleanup);

  it('does not re-create the owner when only the account call failed', async () => {
    api.getSetupStatus
      .mockResolvedValueOnce({ packaged: true, needs_setup: true, owner: null })
      .mockResolvedValueOnce({ packaged: true, needs_setup: false });
    api.createOwner.mockResolvedValue({});
    api.createAccount
      .mockRejectedValueOnce(new Error('disk full'))
      .mockResolvedValueOnce({});
    render(
      <SetupGate>
        <div>the app</div>
      </SetupGate>
    );
    await userEvent.type(await screen.findByLabelText('Your name'), 'Ada');
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('disk full');
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await screen.findByText('the app');
    expect(api.createOwner).toHaveBeenCalledTimes(1);
    expect(api.createAccount).toHaveBeenCalledTimes(2);
  });
});

describe('ownerSlug', () => {
  it.each([
    ['Ada Lovelace', 'ada-lovelace'],
    ['  José  ', 'jose'],
    ['!!!', 'me'],
  ])('%s -> %s', (input, expected) => {
    expect(ownerSlug(input)).toBe(expected);
  });
});

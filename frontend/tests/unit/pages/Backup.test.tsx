import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Backup from '@/pages/Backup';

const mockGetBackupSummary = vi.hoisted(() => vi.fn());
const mockDownloadBackup = vi.hoisted(() => vi.fn());
const mockPreviewBackup = vi.hoisted(() => vi.fn());
const mockRestoreBackup = vi.hoisted(() => vi.fn());
const demo = vi.hoisted(() => ({ readOnly: false }));

vi.mock('@/api', () => ({
  getBackupSummary: mockGetBackupSummary,
  downloadBackup: mockDownloadBackup,
  previewBackup: mockPreviewBackup,
  restoreBackup: mockRestoreBackup,
}));

vi.mock('@/hooks/useDemoReadOnly', () => ({
  useDemoReadOnly: () => ({
    demoReadOnly: demo.readOnly,
    reason: () => (demo.readOnly ? 'read-only demo' : undefined),
  }),
}));

const SUMMARY = {
  owners: [
    { owner: 'alice', documents: 9 },
    { owner: 'bob', documents: 4 },
  ],
  problems: [],
  not_included: [{ what: 'Moneyhub connection tokens', reason: 'Secrets.' }],
  can_restore: true,
};

const PREVIEW = {
  archive_sha256: 'a'.repeat(64),
  created_at: '2026-12-01T10:00:00Z',
  schema_version: 1,
  not_included: [],
  owners: [
    {
      owner: 'alice',
      restorable: true,
      blocked: null,
      new_owner: false,
      changes: [
        { path: 'account/isa.json', change: 'changed' },
        { path: 'account/person.json', change: 'unchanged' },
        { path: 'account/old.json', change: 'removed' },
        { path: 'plan_briefs.json', change: 'kept_not_in_backup' },
      ],
    },
    {
      owner: 'bob',
      restorable: false,
      blocked: 'not_allowed',
      new_owner: false,
      changes: [],
    },
  ],
};

const backupFile = () =>
  new File(['zip'], 'backup.zip', { type: 'application/zip' });

async function choose(file: File) {
  const input = await screen.findByLabelText('Backup file');
  fireEvent.change(input, { target: { files: [file] } });
}

beforeEach(() => {
  demo.readOnly = false;
  mockGetBackupSummary.mockReset().mockResolvedValue(SUMMARY);
  mockDownloadBackup.mockReset().mockResolvedValue(new Blob(['zip']));
  mockPreviewBackup.mockReset().mockResolvedValue(PREVIEW);
  mockRestoreBackup.mockReset().mockResolvedValue({
    status: 'restored',
    owners: [
      {
        owner: 'alice',
        written: ['account/isa.json'],
        removed: ['account/old.json'],
        kept_read_only: [],
      },
    ],
  });
});

describe('Backup page', () => {
  it('lists the account holders a backup holds and what it leaves out', async () => {
    render(<Backup />);

    expect(
      await screen.findByText('alice: 9 saved documents')
    ).toBeInTheDocument();
    expect(screen.getByText('bob: 4 saved documents')).toBeInTheDocument();
    expect(screen.getByText('What a backup leaves out')).toBeInTheDocument();
  });

  it('downloads the backup zip', async () => {
    const createObjectURL = vi.fn(() => 'blob:backup');
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    render(<Backup />);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Download backup' })
    );

    await waitFor(() => expect(mockDownloadBackup).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(anchorClick).toHaveBeenCalledTimes(1));
    expect(createObjectURL).toHaveBeenCalled();
    anchorClick.mockRestore();
  });

  it('shows documents that would not restore before a download', async () => {
    mockGetBackupSummary.mockResolvedValue({
      ...SUMMARY,
      problems: ['alice/account/settings.json: bad'],
    });
    render(<Backup />);

    expect(
      await screen.findByText('alice/account/settings.json: bad')
    ).toBeInTheDocument();
  });

  it('previews a backup and restores only after confirmation', async () => {
    render(<Backup />);
    const file = backupFile();
    await choose(file);

    const aliceBox = await screen.findByRole('checkbox', {
      name: 'Restore alice',
    });
    expect(aliceBox).toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: 'Restore bob' })
    ).toBeDisabled();
    expect(
      screen.getByText('1 changed, 1 removed, 1 kept (not in this backup)')
    ).toBeInTheDocument();
    const restore = screen.getByRole('button', {
      name: /Restore the ticked account holders/,
    });
    expect(restore).toBeDisabled();
    expect(mockRestoreBackup).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole('checkbox', { name: /current data will be replaced/ })
    );
    fireEvent.click(restore);

    await waitFor(() =>
      expect(mockRestoreBackup).toHaveBeenCalledWith(
        file,
        ['alice'],
        'a'.repeat(64)
      )
    );
    expect(await screen.findByText('Restore complete.')).toBeInTheDocument();
    expect(screen.getByText('alice: 1 written, 1 removed')).toBeInTheDocument();
  });

  it('lists every problem in a backup that cannot be restored', async () => {
    const error = Object.assign(
      new Error('This backup cannot be restored; nothing was changed'),
      {
        status: 422,
        body: {
          problems: ['owners/alice/account/isa.json: checksum does not match'],
        },
      }
    );
    mockPreviewBackup.mockRejectedValue(error);
    render(<Backup />);
    await choose(backupFile());

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByText(
        'This backup cannot be restored; nothing was changed'
      )
    ).toBeInTheDocument();
    expect(
      within(alert).getByText(
        'owners/alice/account/isa.json: checksum does not match'
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: /Restore the ticked account holders/,
      })
    ).not.toBeInTheDocument();
  });

  it('lists what a failed restore could not put back', async () => {
    mockRestoreBackup.mockRejectedValue(
      Object.assign(
        new Error('The restore failed and some changes could not be undone'),
        {
          status: 500,
          body: { problems: ['alice/account/isa.json: could not be put back'] },
        }
      )
    );
    render(<Backup />);
    await choose(backupFile());
    await screen.findByRole('checkbox', { name: 'Restore alice' });
    fireEvent.click(
      screen.getByRole('checkbox', { name: /current data will be replaced/ })
    );
    fireEvent.click(
      screen.getByRole('button', { name: /Restore the ticked account holders/ })
    );

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByText(
        'The restore failed and some changes could not be undone'
      )
    ).toBeInTheDocument();
    expect(
      within(alert).getByText('alice/account/isa.json: could not be put back')
    ).toBeInTheDocument();
  });

  it('offers no restore on a read-only demo', async () => {
    demo.readOnly = true;
    render(<Backup />);

    expect(await screen.findByLabelText('Backup file')).toBeDisabled();
  });
});

import { useEffect, useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  downloadBackup,
  getBackupSummary,
  previewBackup,
  restoreBackup,
  type BackupChange,
  type BackupNotIncluded,
  type BackupOwnerPreview,
  type BackupPreview,
  type BackupRestoreResult,
  type BackupSummary,
} from '../api';
import { useDemoReadOnly } from '../hooks/useDemoReadOnly';

/** The message and per-file problems an API error carries (422/500 bodies list them). */
function describeError(err: unknown): { message: string; problems: string[] } {
  const message = err instanceof Error ? err.message : String(err);
  const body = (err as { body?: { problems?: unknown } } | null)?.body;
  const problems = Array.isArray(body?.problems)
    ? body.problems.filter((p): p is string => typeof p === 'string')
    : [];
  return { message, problems };
}

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 250);
}

const COUNTED_CHANGES: BackupChange[] = [
  'added',
  'changed',
  'removed',
  'kept_read_only',
  'kept_not_in_backup',
];

function changeLabel(t: TFunction, change: BackupChange): string {
  const labels: Record<BackupChange, string> = {
    added: t('backup.change.added', 'added'),
    changed: t('backup.change.changed', 'changed'),
    removed: t('backup.change.removed', 'removed'),
    unchanged: t('backup.change.unchanged', 'unchanged'),
    kept_read_only: t('backup.change.keptReadOnly', 'kept (read-only)'),
    kept_not_in_backup: t(
      'backup.change.keptNotInBackup',
      'kept (not in this backup)'
    ),
  };
  return labels[change];
}

function ProblemList({ problems }: { problems: string[] }) {
  if (problems.length === 0) return null;
  return (
    <ul className="list-disc pl-5 text-sm" data-testid="backup-problems">
      {problems.map((problem) => (
        <li key={problem}>{problem}</li>
      ))}
    </ul>
  );
}

function NotIncluded({ items }: { items: BackupNotIncluded[] }) {
  const { t } = useTranslation();
  if (items.length === 0) return null;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer">
        {t('backup.notIncluded', 'What a backup leaves out')}
      </summary>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        {items.map((item) => (
          <li key={item.what}>
            <strong>{item.what}.</strong> {item.reason}
          </li>
        ))}
      </ul>
    </details>
  );
}

function OwnerList({ owners }: { owners: BackupSummary['owners'] }) {
  const { t } = useTranslation();
  if (owners.length === 0) {
    return (
      <p className="text-sm">
        {t('backup.download.none', 'There is no data to back up.')}
      </p>
    );
  }
  return (
    <ul className="list-disc pl-5 text-sm">
      {owners.map((entry) => (
        <li key={entry.owner}>
          {t(
            'backup.download.ownerLine',
            '{{owner}}: {{count}} saved documents',
            { owner: entry.owner, count: entry.documents }
          )}
        </li>
      ))}
    </ul>
  );
}

function SummaryProblems({ problems }: { problems: string[] }) {
  const { t } = useTranslation();
  if (problems.length === 0) return null;
  return (
    <div role="status" className="space-y-1">
      <p className="text-sm font-semibold">
        {t(
          'backup.download.problems',
          'These documents could not be read or would not pass a restore check. Fix them before relying on this backup:'
        )}
      </p>
      <ProblemList problems={problems} />
    </div>
  );
}

function DownloadSection({ summary }: { summary: BackupSummary }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      const blob = await downloadBackup();
      const day = new Date().toISOString().slice(0, 10);
      saveBlob(blob, `allotmint-backup-${day}.zip`);
    } catch (err) {
      setError(describeError(err).message);
    } finally {
      setBusy(false);
    }
  }

  const owners = summary.owners;
  return (
    <section
      className="space-y-3 rounded-lg border p-4"
      aria-labelledby="backup-download"
    >
      <h2 id="backup-download" className="text-lg font-semibold">
        {t('backup.download.title', 'Download my data')}
      </h2>
      <p className="text-sm">
        {t(
          'backup.download.intro',
          'One zip file with every saved document of the account holders you can see, a spreadsheet copy of each ledger and holdings list, and a manifest with a checksum for each file.'
        )}
      </p>
      <OwnerList owners={owners} />
      <SummaryProblems problems={summary.problems} />
      <NotIncluded items={summary.not_included} />
      <button
        type="button"
        className="rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-50"
        onClick={() => void download()}
        disabled={busy || owners.length === 0}
      >
        {busy
          ? t('backup.download.busy', 'Preparing…')
          : t('backup.download.button', 'Download backup')}
      </button>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
    </section>
  );
}

function ownerStatus(t: TFunction, owner: BackupOwnerPreview): string {
  if (owner.blocked === 'needs_admin') {
    return t(
      'backup.restore.needsAdmin',
      "Changes who can see this account holder's data, so only an admin can restore it."
    );
  }
  if (owner.blocked) {
    return t(
      'backup.restore.notAllowed',
      "You can't restore this account holder: you can't see them, or restoring them would add a household user, which needs an admin."
    );
  }
  const counts = COUNTED_CHANGES.map((change) => ({
    change,
    count: owner.changes.filter((c) => c.change === change).length,
  })).filter(({ count }) => count > 0);
  if (counts.length === 0)
    return t('backup.restore.noChanges', 'Nothing would change.');
  const parts = counts.map(
    ({ change, count }) => `${count} ${changeLabel(t, change)}`
  );
  const prefix = owner.new_owner
    ? `${t('backup.restore.newOwner', 'New account holder')}: `
    : '';
  return prefix + parts.join(', ');
}

function PreviewTable({
  preview,
  selected,
  onToggle,
}: {
  preview: BackupPreview;
  selected: Set<string>;
  onToggle: (owner: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <table className="w-full text-left text-sm">
      <thead>
        <tr>
          <th scope="col">{t('backup.restore.restoreColumn', 'Restore')}</th>
          <th scope="col">
            {t('backup.restore.ownerColumn', 'Account holder')}
          </th>
          <th scope="col">
            {t('backup.restore.changesColumn', 'What would change')}
          </th>
        </tr>
      </thead>
      <tbody>
        {preview.owners.map((owner) => (
          <tr key={owner.owner}>
            <td>
              <input
                type="checkbox"
                aria-label={t('backup.restore.choose', 'Restore {{owner}}', {
                  owner: owner.owner,
                })}
                checked={selected.has(owner.owner)}
                disabled={!owner.restorable}
                onChange={() => onToggle(owner.owner)}
              />
            </td>
            <td>{owner.owner}</td>
            <td>
              {ownerStatus(t, owner)}
              {owner.changes.some((c) => c.change !== 'unchanged') && (
                <details>
                  <summary className="cursor-pointer">
                    {t('backup.restore.details', 'Details')}
                  </summary>
                  <ul className="pl-4">
                    {owner.changes
                      .filter((c) => c.change !== 'unchanged')
                      .map((c) => (
                        <li key={c.path}>
                          {c.path}: {changeLabel(t, c.change)}
                        </li>
                      ))}
                  </ul>
                </details>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function RestoreResult({ result }: { result: BackupRestoreResult }) {
  const { t } = useTranslation();
  return (
    <div role="status" className="space-y-1 text-sm">
      <p className="font-semibold">
        {t('backup.restore.done', 'Restore complete.')}
      </p>
      <ul className="list-disc pl-5">
        {result.owners.map((owner) => (
          <li key={owner.owner}>
            {t(
              'backup.restore.doneLine',
              '{{owner}}: {{written}} written, {{removed}} removed',
              {
                owner: owner.owner,
                written: owner.written.length,
                removed: owner.removed.length,
              }
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

type ErrorInfo = ReturnType<typeof describeError>;

/** ``current`` with ``owner`` ticked if it was not, and unticked if it was. */
function toggled(current: Set<string>, owner: string): Set<string> {
  const next = new Set(current);
  if (next.has(owner)) next.delete(owner);
  else next.add(owner);
  return next;
}

function useRestoreFlow() {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorInfo | null>(null);
  const [result, setResult] = useState<BackupRestoreResult | null>(null);

  async function choose(next: File | null) {
    setFile(next);
    setPreview(null);
    setSelected(new Set());
    setConfirmed(false);
    setError(null);
    setResult(null);
    if (!next) return;
    setBusy(true);
    try {
      const checked = await previewBackup(next);
      setPreview(checked);
      setSelected(
        new Set(checked.owners.filter((o) => o.restorable).map((o) => o.owner))
      );
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  const toggle = (owner: string) =>
    setSelected((current) => toggled(current, owner));

  async function restore() {
    if (!file || !preview) return;
    setBusy(true);
    setError(null);
    try {
      setResult(
        await restoreBackup(file, [...selected], preview.archive_sha256)
      );
      setPreview(null);
      setConfirmed(false);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return {
    preview,
    selected,
    confirmed,
    setConfirmed,
    busy,
    error,
    result,
    choose,
    toggle,
    restore,
  };
}

function ConfirmRestore({
  flow,
  preview,
  disabled,
}: {
  flow: ReturnType<typeof useRestoreFlow>;
  preview: BackupPreview;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const blocked =
    disabled || flow.busy || !flow.confirmed || flow.selected.size === 0;
  return (
    <div className="space-y-3">
      <p className="text-sm">
        {t('backup.restore.made', 'Backup made {{date}}.', {
          date: new Date(preview.created_at).toLocaleString(),
        })}
      </p>
      <PreviewTable
        preview={preview}
        selected={flow.selected}
        onToggle={flow.toggle}
      />
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={flow.confirmed}
          onChange={(event) => flow.setConfirmed(event.target.checked)}
        />
        {t(
          'backup.restore.confirm',
          "I understand the ticked account holders' current data will be replaced by the backup's."
        )}
      </label>
      <button
        type="button"
        className="rounded bg-red-600 px-4 py-2 text-white disabled:opacity-50"
        disabled={blocked}
        onClick={() => void flow.restore()}
      >
        {t(
          'backup.restore.button',
          'Restore the ticked account holders ({{count}})',
          {
            count: flow.selected.size,
          }
        )}
      </button>
    </div>
  );
}

function RestoreSection({ canRestore }: { canRestore: boolean }) {
  const { t } = useTranslation();
  const { demoReadOnly, reason } = useDemoReadOnly();
  const flow = useRestoreFlow();
  const disabled = !canRestore || demoReadOnly;

  return (
    <section
      className="space-y-3 rounded-lg border p-4"
      aria-labelledby="backup-restore"
    >
      <h2 id="backup-restore" className="text-lg font-semibold">
        {t('backup.restore.title', 'Restore from a backup')}
      </h2>
      <p className="text-sm">
        {t(
          'backup.restore.intro',
          'Choose a backup file. It is checked in full and nothing changes until you confirm. Each account holder you tick is replaced with exactly what the backup holds; everyone else is left alone.'
        )}
      </p>
      {!canRestore && (
        <p className="text-sm">
          {t(
            'backup.restore.readOnly',
            "This deployment's data is read-only, so it cannot be restored here."
          )}
        </p>
      )}
      <label className="block text-sm">
        {t('backup.restore.file', 'Backup file')}
        <input
          type="file"
          accept=".zip,application/zip"
          className="mt-1 block"
          disabled={disabled || flow.busy}
          title={reason()}
          onChange={(event: ChangeEvent<HTMLInputElement>) =>
            void flow.choose(event.target.files?.[0] ?? null)
          }
        />
      </label>
      {flow.busy && (
        <p className="text-sm">{t('backup.restore.checking', 'Working…')}</p>
      )}
      {flow.error && (
        <div role="alert" className="space-y-1 text-sm text-red-600">
          <p>{flow.error.message}</p>
          <ProblemList problems={flow.error.problems} />
        </div>
      )}
      {flow.preview && (
        <ConfirmRestore
          flow={flow}
          preview={flow.preview}
          disabled={disabled}
        />
      )}
      {flow.result && <RestoreResult result={flow.result} />}
    </section>
  );
}

export default function Backup() {
  const { t } = useTranslation();
  const [summary, setSummary] = useState<BackupSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getBackupSummary()
      .then((data) => {
        if (!cancelled) setSummary(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(describeError(err).message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="container mx-auto max-w-3xl space-y-6 p-4">
      <header>
        <h1 className="mb-1 text-2xl font-bold md:text-4xl">
          {t('app.modes.backup', 'Backup & Restore')}
        </h1>
        <p className="text-sm text-[var(--surface-muted-color)]">
          {t(
            'backup.intro',
            'Keep your own copy of everything you have entered, and put it back after a bad edit or when moving to another installation.'
          )}
        </p>
      </header>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      {!summary && !error && (
        <p className="text-sm">{t('backup.loading', 'Loading…')}</p>
      )}
      {summary && <DownloadSection summary={summary} />}
      {summary && <RestoreSection canRestore={summary.can_restore} />}
    </div>
  );
}

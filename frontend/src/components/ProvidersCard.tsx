import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { createProvider, deleteProvider, updateProvider } from '../api';
import { useDemoReadOnly } from '../hooks/useDemoReadOnly';
import { notifyProvidersChanged, useProviders } from '../hooks/useProviders';
import type { Provider } from '../types';
import { FIELD_CLASS, PROVIDER_NAME_MAX_LENGTH } from './accountFormFields';
import { ProviderName } from './ProviderName';

const BUTTON =
  'rounded btn-outline px-3 py-1 text-sm disabled:cursor-not-allowed disabled:opacity-50';

// An API error's message is the backend's `detail`, which says what to fix.
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

type FormProps = {
  provider: Provider | null;
  onSaved: () => void;
  onCancel: () => void;
};

/** Add a provider, or edit one's name and website. */
function ProviderForm({ provider, onSaved, onCancel }: FormProps) {
  const { t } = useTranslation();
  const { demoReadOnly, reason } = useDemoReadOnly();
  const [name, setName] = useState(provider?.name ?? '');
  const [url, setUrl] = useState(provider?.url ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const payload = { name: name.trim(), url: url.trim() };
      if (provider) await updateProvider(provider.id, payload);
      else await createProvider(payload);
      onSaved();
    } catch (err) {
      setError(t('providers.failed', { error: errorText(err) }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="mt-3 space-y-3 rounded-lg border border-[var(--surface-card-border)] bg-black/20 p-4"
    >
      {error && (
        <div role="alert" className="text-sm text-red-500">
          {error}
        </div>
      )}
      <div>
        <label
          htmlFor="provider-name"
          className="mb-1 block text-sm text-[var(--surface-muted-color)]"
        >
          {t('providers.name')}
        </label>
        <input
          id="provider-name"
          type="text"
          required
          value={name}
          maxLength={PROVIDER_NAME_MAX_LENGTH}
          onChange={(event) => setName(event.target.value)}
          className={FIELD_CLASS}
        />
      </div>
      <div>
        <label
          htmlFor="provider-url"
          className="mb-1 block text-sm text-[var(--surface-muted-color)]"
        >
          {t('providers.url')}
        </label>
        <input
          id="provider-url"
          type="url"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          className={FIELD_CLASS}
        />
      </div>
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={busy || demoReadOnly || !name.trim()}
          title={reason()}
          className={BUTTON}
        >
          {busy ? t('accountManagement.saving') : t('accountManagement.save')}
        </button>
        <button type="button" onClick={onCancel} className={BUTTON}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

type RowProps = {
  provider: Provider;
  onEdit: () => void;
  onRemove: () => void;
};

function ProviderRow({ provider, onEdit, onRemove }: RowProps) {
  const { t } = useTranslation();
  const { demoReadOnly, reason } = useDemoReadOnly();
  const action = (label: string, onClick: () => void) => (
    <button
      type="button"
      onClick={onClick}
      disabled={demoReadOnly}
      title={reason()}
      aria-label={`${label} ${provider.name}`}
      className="underline"
    >
      {label}
    </button>
  );
  return (
    <li className="flex flex-wrap items-center gap-3 text-sm text-[var(--surface-muted-color)]">
      <ProviderName provider={provider} />
      <span className="min-w-0 break-all text-[var(--surface-muted-color)]">{provider.url}</span>
      <span className="ml-auto flex gap-3">
        {action(t('providers.edit'), onEdit)}
        {action(t('providers.remove'), onRemove)}
      </span>
    </li>
  );
}

/** The provider list every household user shares: add, rename, link and remove (#11643). */
export function ProvidersCard() {
  const { t } = useTranslation();
  const { demoReadOnly, reason } = useDemoReadOnly();
  const { providers, failed } = useProviders();
  // `null` is closed; `"new"` adds; a provider is being edited.
  const [editing, setEditing] = useState<Provider | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The card starts closed: the list is long and rarely needed.
  const [open, setOpen] = useState(false);
  const panelId = useId();

  function saved() {
    setEditing(null);
    setError(null);
    notifyProvidersChanged();
  }

  async function remove(provider: Provider) {
    if (!window.confirm(t('providers.removeConfirm', { name: provider.name })))
      return;
    try {
      await deleteProvider(provider.id);
      saved();
    } catch (err) {
      setError(t('providers.failed', { error: errorText(err) }));
    }
  }

  return (
    <section className="mb-6 rounded-lg border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold text-[var(--surface-card-color)]">
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            aria-controls={panelId}
            title={open ? t('providers.hide') : t('providers.show')}
            className="flex items-center gap-2 text-left"
          >
            <span
              aria-hidden="true"
              className={`inline-block text-sm transition-transform ${open ? 'rotate-90' : ''}`}
            >
              ▶
            </span>
            <span>{t('providers.title')}</span>
            <span className="text-sm font-normal text-[var(--surface-muted-color)]">
              ({providers.length})
            </span>
          </button>
        </h2>
        <button
          type="button"
          onClick={() => {
            setOpen(true);
            setEditing('new');
          }}
          disabled={editing === 'new' || demoReadOnly}
          title={reason()}
          className={`ml-auto ${BUTTON}`}
        >
          + {t('providers.add')}
        </button>
      </div>
      {(error || failed) && (
        <div role="alert" className="mt-3 text-sm text-red-400">
          {error ?? t('providers.loadFailed')}
        </div>
      )}
      <div id={panelId} hidden={!open} className="mt-1">
        <p className="mb-3 text-sm text-[var(--surface-muted-color)]">{t('providers.subtitle')}</p>
        {providers.length === 0 ? (
          <p className="text-sm text-[var(--surface-muted-color)]">{t('providers.empty')}</p>
        ) : (
          <ul className="space-y-2">
            {providers.map((provider) => (
              <ProviderRow
                key={provider.id}
                provider={provider}
                onEdit={() => setEditing(provider)}
                onRemove={() => void remove(provider)}
              />
            ))}
          </ul>
        )}
        {editing && (
          <ProviderForm
            key={editing === 'new' ? 'new' : editing.id}
            provider={editing === 'new' ? null : editing}
            onSaved={saved}
            onCancel={() => setEditing(null)}
          />
        )}
      </div>
    </section>
  );
}

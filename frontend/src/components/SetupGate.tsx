import { useCallback, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { createAccount, createOwner, getSetupStatus } from '../api';
import type { SetupStatus } from '../api';
import { ownerSlug } from '../utils/ownerSlug';

const ACCOUNT_TYPES = ['isa', 'sipp', 'brokerage', 'savings'] as const;
const CURRENCIES = ['GBP', 'USD', 'EUR'] as const;
const FIELD_CLASS =
  'w-full rounded border border-gray-600 bg-gray-800 px-2 py-1';

type SetupFormProps = { existing: SetupStatus; onDone: () => void };

function SetupForm({ existing, onDone }: SetupFormProps) {
  const { t } = useTranslation();
  const [name, setName] = useState(existing.full_name ?? '');
  const [accountType, setAccountType] =
    useState<(typeof ACCOUNT_TYPES)[number]>('isa');
  const [currency, setCurrency] = useState<(typeof CURRENCIES)[number]>('GBP');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Remembered once created, so a retry after a failed account call does not
  // POST the owner again (which would 409 forever).
  const [createdOwner, setCreatedOwner] = useState<string | null>(null);
  const resuming = Boolean(existing.owner) || createdOwner !== null;

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!resuming && !name.trim()) {
      setError(t('setup.nameRequired', 'Please enter your name.'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      let owner = existing.owner ?? createdOwner;
      if (!owner) {
        owner = ownerSlug(name);
        await createOwner({ owner, full_name: name.trim() });
        setCreatedOwner(owner);
      }
      await createAccount({ owner, account_type: accountType, currency });
      onDone();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('setup.failed', 'Could not create the account.')
      );
      setSubmitting(false);
    }
  };

  return (
    <main style={{ maxWidth: 480, margin: '2rem auto', padding: '1rem' }}>
      <h1>{t('setup.title', 'Welcome to AllotMint')}</h1>
      <p>
        {t(
          'setup.intro',
          'Create your first account to get started. Everything stays on this computer.'
        )}
      </p>
      <form onSubmit={submit} noValidate className="space-y-4">
        {error && (
          <div role="alert" style={{ color: 'red' }}>
            {error}
          </div>
        )}
        <div>
          <label htmlFor="setup-name">{t('setup.yourName', 'Your name')}</label>
          <input
            id="setup-name"
            type="text"
            value={name}
            disabled={resuming}
            onChange={(e) => setName(e.target.value)}
            className={FIELD_CLASS}
          />
        </div>
        <div>
          <label htmlFor="setup-account-type">
            {t('setup.accountType', 'Account type')}
          </label>
          <select
            id="setup-account-type"
            value={accountType}
            onChange={(e) =>
              setAccountType(e.target.value as (typeof ACCOUNT_TYPES)[number])
            }
            className={FIELD_CLASS}
          >
            {ACCOUNT_TYPES.map((type) => (
              <option key={type} value={type}>
                {type.toUpperCase()}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="setup-currency">
            {t('setup.currency', 'Currency')}
          </label>
          <select
            id="setup-currency"
            value={currency}
            onChange={(e) =>
              setCurrency(e.target.value as (typeof CURRENCIES)[number])
            }
            className={FIELD_CLASS}
          >
            {CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" disabled={submitting}>
          {submitting
            ? t('setup.creating', 'Creating…')
            : t('setup.create', 'Create account')}
        </button>
      </form>
    </main>
  );
}

/**
 * Blocks the app behind first-run setup in the packaged desktop build.
 *
 * Fails open: if the status call errors (older backend, offline) the app
 * renders as before, so this can never lock out a working install.
 */
export function SetupGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(() => {
    getSetupStatus()
      .then(setStatus)
      .catch(() => setStatus(null))
      .finally(() => setLoaded(true));
  }, []);

  useEffect(load, [load]);

  if (!loaded) {
    return (
      <div role="status" className="app-loading">
        {t('mainApp.loading')}
      </div>
    );
  }
  if (status?.needs_setup) {
    return <SetupForm existing={status} onDone={load} />;
  }
  return <>{children}</>;
}

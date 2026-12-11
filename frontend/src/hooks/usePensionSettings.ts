import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getPensionSettings,
  putPensionSettings,
  type PensionForecastSettings,
} from '../api';
import { useAuth } from '../AuthContext';

export const PENSION_SETTINGS_SAVE_DELAY_MS = 400;

export type PensionSettingsError = { kind: 'load' | 'save'; message: string };

type Session = {
  owner: string;
  settings: PensionForecastSettings;
  // Nothing is written until the saved copy has been read, so a slow or failed
  // load can never overwrite it with a partial one.
  loaded: boolean;
  dirty: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

// Module-wide so a load after navigating away and back waits for the last save.
let saveQueue: Promise<unknown> = Promise.resolve();

/** Resolves once every save started so far has finished, even a failed one. */
export const pensionSettingsSaved = (): Promise<unknown> => saveQueue;

const newSession = (owner: string): Session => ({
  owner,
  settings: {},
  loaded: false,
  dirty: false,
});

const hasKeys = (settings: PensionForecastSettings) =>
  Object.keys(settings).length > 0;

const toError = (
  kind: PensionSettingsError['kind'],
  ex: unknown
): PensionSettingsError => ({
  kind,
  message: ex instanceof Error ? ex.message : String(ex),
});

/**
 * The owner's saved Pension Forecast inputs. `update` applies a change at once
 * and saves it shortly afterwards; a key set to `undefined` reverts to the
 * page default. `loading` is true until the owner's saved copy has been read
 * (or has failed to), while `settings` may still be missing saved values.
 * `reload` reads the saved copy again after a failed load.
 */
export function usePensionSettings(owner: string) {
  const { demoReadOnly } = useAuth();
  const demoReadOnlyRef = useRef(demoReadOnly);
  demoReadOnlyRef.current = demoReadOnly;
  const sessionRef = useRef<Session>(newSession(''));
  const [state, setState] = useState<{
    owner: string;
    settings: PensionForecastSettings;
  }>({ owner: '', settings: {} });
  const [error, setError] = useState<PensionSettingsError | null>(null);
  const [settledOwner, setSettledOwner] = useState('');
  // Counts confirmed saves, for figures the server derives from the inputs.
  const [savedVersion, setSavedVersion] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  const flush = useCallback((session: Session) => {
    clearTimeout(session.timer);
    if (!session.loaded || !session.dirty) return;
    const body = session.settings;
    const report = (next: PensionSettingsError | null) => {
      if (sessionRef.current === session) setError(next);
    };
    saveQueue = saveQueue
      .then(() => putPensionSettings(session.owner, body))
      .then(
        () => {
          // Dirty until confirmed, so leaving the page retries a failed save.
          if (session.settings === body) session.dirty = false;
          report(null);
          setSavedVersion((version) => version + 1);
        },
        (ex: unknown) => report(toError('save', ex))
      );
  }, []);

  useEffect(() => {
    // Changes made before the owner was known belong to the first one.
    const previous = sessionRef.current;
    const session = newSession(owner);
    if (!previous.owner) {
      session.settings = previous.settings;
      session.dirty = !demoReadOnlyRef.current && hasKeys(previous.settings);
    }
    sessionRef.current = session;
    setState({ owner, settings: session.settings });
    setError(null);
    setSettledOwner('');
    if (!owner) return;
    saveQueue
      .then(() => getPensionSettings(owner))
      .then((saved) => {
        // Changes made while loading win over the saved copy.
        session.settings = { ...saved, ...session.settings };
        session.loaded = true;
        if (sessionRef.current !== session) return flush(session);
        setState({ owner, settings: session.settings });
        setSettledOwner(owner);
        flush(session);
      })
      .catch((ex: unknown) => {
        if (sessionRef.current !== session) return;
        setError(toError('load', ex));
        setSettledOwner(owner);
      });
    const flushNow = () => flush(session);
    window.addEventListener('pagehide', flushNow);
    return () => {
      window.removeEventListener('pagehide', flushNow);
      flushNow();
      sessionRef.current = newSession('');
    };
  }, [owner, flush, attempt]);

  const update = useCallback(
    (patch: PensionForecastSettings) => {
      const session = sessionRef.current;
      // With no owner yet the change still shows. That session never loads; the
      // first owner adopts the change and saves it.
      session.settings = { ...session.settings, ...patch };
      setState({ owner: session.owner, settings: session.settings });
      if (demoReadOnly) return;
      session.dirty = true;
      clearTimeout(session.timer);
      session.timer = setTimeout(
        () => flush(session),
        PENSION_SETTINGS_SAVE_DELAY_MS
      );
    },
    [demoReadOnly, flush]
  );

  const settings: PensionForecastSettings =
    state.owner === owner ? state.settings : {};
  const loading = Boolean(owner) && settledOwner !== owner;
  return {
    settings,
    update,
    error,
    loading,
    readOnly: demoReadOnly,
    savedVersion,
    reload,
  };
}

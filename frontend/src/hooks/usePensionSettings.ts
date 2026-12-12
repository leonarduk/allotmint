import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getPensionPlanHistory,
  getPensionSettings,
  putPensionPlanLock,
  putPensionSettings,
  undoPensionPlanChange,
  type PensionForecastSettings,
  type PensionPlanHistory,
} from '../api';
import { useAuth } from '../AuthContext';

export const PENSION_SETTINGS_SAVE_DELAY_MS = 400;

export type PensionSettingsError = {
  kind: 'load' | 'save' | 'history' | 'lock' | 'undo';
  message: string;
};

/** The change the last save made, so it can be offered for undo. */
export type PensionSavedChange = {
  entryId: string;
  /** When the input was changed; matches up a change saved on two people. */
  changedAt: number;
};

type Session = {
  owner: string;
  settings: PensionForecastSettings;
  // Nothing is written until the saved copy has been read, so a slow or failed
  // load can never overwrite it with a partial one.
  loaded: boolean;
  dirty: boolean;
  timer?: ReturnType<typeof setTimeout>;
  changedAt: number;
  history: PensionPlanHistory | null;
  // The latest change log read. Kept out of the save queue, which loads
  // elsewhere wait on; only the next write needs it first.
  historyRead: Promise<void>;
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
  changedAt: 0,
  history: null,
  historyRead: Promise.resolve(),
});

const hasKeys = (settings: PensionForecastSettings) =>
  Object.keys(settings).length > 0;

const latestEntry = (history: PensionPlanHistory | null) =>
  history?.entries.find((entry) => !entry.undone);

const isLockedResponse = (ex: unknown) =>
  (ex as { status?: number } | null)?.status === 423;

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
 *
 * Each save is logged on the server: `savedChange` is the one that can be
 * undone, and a `locked` plan ignores `update`.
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
  // Whether the stored copy held anything when it was read; edits do not count.
  const [storedPlan, setStoredPlan] = useState(false);
  // Counts confirmed saves, for figures the server derives from the inputs.
  const [savedVersion, setSavedVersion] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [log, setLog] = useState<{
    owner: string;
    history: PensionPlanHistory;
  } | null>(null);
  const [savedChange, setSavedChange] = useState<
    (PensionSavedChange & { owner: string }) | null
  >(null);

  const report = useCallback(
    (session: Session, next: PensionSettingsError | null) => {
      if (sessionRef.current === session) setError(next);
    },
    []
  );

  const showHistory = useCallback(
    (session: Session, history: PensionPlanHistory) => {
      session.history = history;
      if (sessionRef.current === session)
        setLog({ owner: session.owner, history });
    },
    []
  );

  const refreshHistory = useCallback(
    async (session: Session) => {
      try {
        showHistory(session, await getPensionPlanHistory(session.owner));
      } catch (ex) {
        report(session, toError('history', ex));
      }
    },
    [report, showHistory]
  );

  const showSettings = useCallback(
    (session: Session, settings: PensionForecastSettings) => {
      session.settings = settings;
      session.dirty = false;
      if (sessionRef.current !== session) return;
      setState({ owner: session.owner, settings });
      setSavedVersion((version) => version + 1);
    },
    []
  );

  // Drops anything unsaved and shows the stored copy.
  const reread = useCallback(
    async (session: Session) => {
      try {
        showSettings(session, await getPensionSettings(session.owner));
      } catch (ex) {
        report(session, toError('load', ex));
      }
      await refreshHistory(session);
    },
    [refreshHistory, report, showSettings]
  );

  // After a save: offer the change it logged, unless another is already pending.
  const noteSaved = useCallback(
    async (session: Session, changedAt: number) => {
      const known = session.history !== null;
      const before = latestEntry(session.history);
      await refreshHistory(session);
      const entry = latestEntry(session.history);
      if (!known || !entry || sessionRef.current !== session) return;
      if (session.changedAt !== changedAt) return;
      if (before?.id === entry.id && before.at === entry.at) return;
      setSavedChange({ owner: session.owner, entryId: entry.id, changedAt });
    },
    [refreshHistory]
  );

  const flush = useCallback((session: Session) => {
    clearTimeout(session.timer);
    if (!session.loaded || !session.dirty) return;
    const body = session.settings;
    const { changedAt } = session;
    saveQueue = saveQueue
      .then(() => session.historyRead)
      .then(() => putPensionSettings(session.owner, body))
      .then(
        () => {
          // Dirty until confirmed, so leaving the page retries a failed save.
          if (session.settings === body) session.dirty = false;
          report(session, null);
          setSavedVersion((version) => version + 1);
          if (sessionRef.current === session) setStoredPlan(true);
          session.historyRead = noteSaved(session, changedAt);
        },
        async (ex: unknown) => {
          // Locked elsewhere: retrying cannot work, so show what is stored.
          if (isLockedResponse(ex)) await reread(session);
          report(session, toError('save', ex));
        }
      );
  }, [noteSaved, report, reread]);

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
    setStoredPlan(false);
    setSavedChange(null);
    if (!owner) return;
    saveQueue
      .then(() => getPensionSettings(owner))
      .then((saved) => {
        // Changes made while loading win over the saved copy.
        session.settings = { ...saved, ...session.settings };
        session.loaded = true;
        if (sessionRef.current !== session) return flush(session);
        setState({ owner, settings: session.settings });
        setStoredPlan(hasKeys(saved));
        setSettledOwner(owner);
        // Read before the first save, so that save can be told apart.
        session.historyRead = refreshHistory(session);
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
  }, [owner, flush, refreshHistory, attempt]);

  const update = useCallback(
    (patch: PensionForecastSettings) => {
      const session = sessionRef.current;
      if (session.history?.locked) return;
      session.changedAt = Date.now();
      setSavedChange(null);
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

  // Saves anything pending, then runs `action` after it in the same queue.
  const enqueue = useCallback(
    (kind: 'lock' | 'undo', action: (session: Session) => Promise<void>) => {
      const session = sessionRef.current;
      if (demoReadOnly || !session.loaded) return Promise.resolve();
      flush(session);
      setSavedChange(null);
      const done = saveQueue.then(async () => {
        await session.historyRead;
        try {
          await action(session);
          report(session, null);
        } catch (ex) {
          await reread(session);
          report(session, toError(kind, ex));
        }
      });
      saveQueue = done;
      return done;
    },
    [demoReadOnly, flush, report, reread]
  );

  const undo = useCallback(
    () =>
      enqueue('undo', async (session) => {
        const entry = latestEntry(session.history);
        if (!entry) return;
        const result = await undoPensionPlanChange(session.owner, entry.id);
        showSettings(session, result.settings);
        showHistory(session, result.history);
      }),
    [enqueue, showHistory, showSettings]
  );

  const setLocked = useCallback(
    (locked: boolean) =>
      enqueue('lock', async (session) => {
        showHistory(session, await putPensionPlanLock(session.owner, locked));
      }),
    [enqueue, showHistory]
  );

  /** Read the stored plan again: after a failed load, or another change to it. */
  const reload = useCallback(() => {
    const session = sessionRef.current;
    // Never read: start over.
    if (!session.loaded) return setAttempt((n) => n + 1);
    flush(session);
    saveQueue = saveQueue.then(() => {
      report(session, null);
      return reread(session);
    });
  }, [flush, report, reread]);

  const settings: PensionForecastSettings =
    state.owner === owner ? state.settings : {};
  const history = log?.owner === owner ? log.history : null;
  const loading = Boolean(owner) && settledOwner !== owner;
  return {
    settings,
    update,
    error,
    loading,
    /** True once loaded, if this owner has a saved plan, including one saved this visit (#12186). */
    planSaved: !loading && storedPlan,
    readOnly: demoReadOnly,
    savedVersion,
    history,
    locked: Boolean(history?.locked),
    savedChange: savedChange?.owner === owner ? savedChange : null,
    undo,
    setLocked,
    reload,
  };
}

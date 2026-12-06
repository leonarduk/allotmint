import { useCallback, useEffect, useState } from 'react';
import { getConfig, updateConfig } from '../../api';
import { useConfig } from '../../ConfigContext';
import {
  type ConfigSaveError,
  type ConfigState,
  type ConfigValue,
  toConfigSaveError,
} from '../../utils/configForm';
import {
  buildConfigPayload,
  type LoadedConfig,
  toLoadedConfig,
} from './configDraft';
import { groupOfId, needsRestart } from './settingsMeta';
import { useConfigSources } from './useConfigSources';
import { useMcpSwitches } from './useMcpSwitches';

export interface SaveState {
  group: string;
  status: 'saving' | 'saved' | 'error';
  error: ConfigSaveError | null;
  /** Ids saved by this save that take effect only after a restart. */
  restartIds: string[];
}

function useLoadedConfig() {
  const [loaded, setLoaded] = useState<LoadedConfig | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    const cfg = await getConfig();
    setLoaded(toLoadedConfig(cfg as Record<string, unknown>));
  }, []);
  const load = useCallback(() => {
    setLoadError(null);
    reload().catch((err: unknown) => {
      console.error('Failed to load config', err);
      setLoadError(err instanceof Error ? err.message : String(err));
    });
  }, [reload]);
  useEffect(() => {
    load();
  }, [load]);
  return { loaded, setLoaded, loadError, load, reload };
}

/** Unsaved edits warn before the tab is closed or reloaded. */
function useUnsavedWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
}

function without(draft: ConfigState, ids: string[]): ConfigState {
  const next = { ...draft };
  ids.forEach((id) => delete next[id]);
  return next;
}

/**
 * The config as last loaded plus the unsaved edits. Edits are kept across
 * groups and views; each group saves only its own.
 */
export function useSettingsForm() {
  const { refreshConfig } = useConfig();
  const { loaded, setLoaded, loadError, load, reload } = useLoadedConfig();
  const mcp = useMcpSwitches();
  const envSource = useConfigSources();
  const [draft, setDraft] = useState<ConfigState>({});
  const [save, setSave] = useState<SaveState | null>(null);
  useUnsavedWarning(Object.keys(draft).length > 0);

  const savedValue = (id: string): ConfigValue | undefined =>
    loaded?.saved[id] ?? mcp.savedValue(id);
  const value = (id: string) => draft[id] ?? savedValue(id);
  const change = (id: string, next: ConfigValue) =>
    setDraft((prev) =>
      next === savedValue(id) ? without(prev, [id]) : { ...prev, [id]: next }
    );
  const changedIds = (group: string) =>
    Object.keys(draft).filter((id) => groupOfId(id) === group);
  const discard = (group: string) => {
    setDraft((prev) => without(prev, changedIds(group)));
    setSave(null);
  };

  async function saveGroup(group: string) {
    const ids = changedIds(group);
    if (!loaded || !ids.length) return;
    setSave({ group, status: 'saving', error: null, restartIds: [] });
    try {
      await updateConfig(buildConfigPayload(ids, draft, loaded, mcp));
      await refreshConfig();
      await reload();
      if (group === 'chat') mcp.reload();
      // An edit made while the save was in flight stays unsaved.
      setDraft((prev) =>
        without(
          prev,
          ids.filter((id) => prev[id] === draft[id])
        )
      );
      setSave({
        group,
        status: 'saved',
        error: null,
        restartIds: ids.filter(needsRestart),
      });
    } catch (err) {
      console.error('Failed to save config', err);
      setSave({
        group,
        status: 'error',
        error: toConfigSaveError(err),
        restartIds: [],
      });
    }
  }

  /** Record a setting that was saved on its own, outside a group Save. */
  const markSaved = (id: string, next: ConfigValue) =>
    setLoaded(
      (prev) => prev && { ...prev, saved: { ...prev.saved, [id]: next } }
    );

  return {
    loaded,
    loadError,
    load,
    mcp,
    envSource,
    save,
    savedValue,
    value,
    change,
    changedIds,
    discard,
    saveGroup,
    markSaved,
  };
}

export type SettingsForm = ReturnType<typeof useSettingsForm>;

import {
  type ConfigState,
  type ConfigValue,
  textKeys,
  toConfigState,
  toPayloadValue,
} from '../../utils/configForm';
import { settingMeta, splitId, TAB_KEYS } from './settingsMeta';

export interface SwitchState {
  name: string;
  enabled: boolean;
}

export interface McpSwitchLists {
  tools: SwitchState[];
  toolsets: SwitchState[];
}

export interface LoadedConfig {
  /** Form values by id (`key`, `tabs.<page>`, `<object>.<field>`). */
  saved: ConfigState;
  /** Keys the backend returned as strings, so an edit must stay a string. */
  textKeys: Set<string>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toText(value: unknown): string | boolean {
  if (typeof value === 'boolean') return value;
  return value == null ? '' : String(value);
}

export function toLoadedConfig(cfg: Record<string, unknown>): LoadedConfig {
  const saved = toConfigState(cfg);
  const tabs = asRecord(cfg.tabs);
  delete saved.tabs;
  // The override is offered even when the backend leaves the key out.
  saved.local_login_email ??= '';
  TAB_KEYS.forEach((tab) => {
    saved[`tabs.${tab}`] = Boolean(tabs[tab]);
  });
  Object.entries(cfg).forEach(([key, value]) => {
    const meta = settingMeta(key);
    if (meta.type === 'list' && Array.isArray(value)) {
      saved[key] = value.join('\n');
    }
    if (meta.type !== 'object') return;
    const stored = asRecord(value);
    Object.entries(meta.fields ?? {}).forEach(([name, type]) => {
      saved[`${key}.${name}`] =
        type === 'boolean' ? Boolean(stored[name]) : toText(stored[name]);
    });
  });
  return { saved, textKeys: textKeys(cfg) };
}

function toNumber(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed || trimmed === 'null') return null;
  const number = Number(trimmed);
  // Anything else is sent as typed, for the backend to reject with a reason.
  return Number.isFinite(number) ? number : text;
}

function toList(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function toFieldValue(
  key: string,
  value: ConfigValue,
  loaded: LoadedConfig
): unknown {
  if (typeof value !== 'string') return value;
  const { type } = settingMeta(key);
  if (type === 'number') return toNumber(value);
  if (type === 'list') return toList(value);
  if (type === 'auto') return toPayloadValue(value, loaded.textKeys.has(key));
  return toPayloadValue(value, true);
}

function switchMap(
  switches: SwitchState[],
  prefix: string,
  draft: ConfigState
): Record<string, boolean> {
  return Object.fromEntries(
    switches.map((item) => {
      const edited = draft[`${prefix}.${item.name}`];
      return [item.name, typeof edited === 'boolean' ? edited : item.enabled];
    })
  );
}

/**
 * Sent under the `mcp` section: config.yaml flattens one level, so a top-level
 * mcp_tools map would be read back as separate keys. The tool map always goes
 * with it: the backend folds old names of merged tools into their new ones
 * whenever it is saved (#8587).
 */
function mcpPayload(draft: ConfigState, mcp: McpSwitchLists) {
  const payload: Record<string, unknown> = {
    mcp_tools: switchMap(mcp.tools, 'mcp_tools', draft),
  };
  if (mcp.toolsets.length) {
    payload.mcp_toolsets = switchMap(mcp.toolsets, 'mcp_toolsets', draft);
  }
  return payload;
}

function tabsPayload(draft: ConfigState, loaded: LoadedConfig) {
  return Object.fromEntries(
    TAB_KEYS.map((tab) => {
      const id = `tabs.${tab}`;
      return [tab, Boolean(draft[id] ?? loaded.saved[id])];
    })
  );
}

const UI_KEYS = new Set(['theme', 'relative_view_enabled']);

function child(
  parent: Record<string, unknown>,
  key: string
): Record<string, unknown> {
  parent[key] ??= {};
  return parent[key] as Record<string, unknown>;
}

/**
 * The PUT /config body for the edited ids only, so an untouched setting never
 * writes its resolved value back into config.yaml (#7896). Flat keys stay flat:
 * the backend routes them into their sections (#7895, #7904).
 */
export function buildConfigPayload(
  ids: string[],
  draft: ConfigState,
  loaded: LoadedConfig,
  mcp: McpSwitchLists
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  const edits = Object.fromEntries(ids.map((id) => [id, draft[id]]));
  for (const id of ids) {
    const { head, name } = splitId(id);
    if (head === 'tabs') {
      child(payload, 'ui').tabs = tabsPayload(edits, loaded);
    } else if (head === 'mcp_tools' || head === 'mcp_toolsets') {
      payload.mcp = mcpPayload(edits, mcp);
    } else if (name !== null) {
      // Object settings are only read back from inside their section.
      const section = child(payload, settingMeta(head).section ?? head);
      const { fields } = settingMeta(head);
      const value = edits[id];
      child(section, head)[name] =
        fields?.[name] === 'number' ? toNumber(String(value)) : value;
    } else if (UI_KEYS.has(id)) {
      child(payload, 'ui')[id] = toFieldValue(id, edits[id], loaded);
    } else {
      payload[id] = toFieldValue(id, edits[id], loaded);
    }
  }
  return payload;
}

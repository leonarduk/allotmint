import { orderedTabPlugins, type TabPluginId } from '../../tabPlugins';
import type { ConfigValue } from '../../utils/configForm';
import raw from './settingsMeta.json';

export type SettingType =
  | 'boolean'
  | 'number'
  | 'text'
  | 'time'
  | 'list'
  | 'select'
  | 'theme'
  | 'localLogin'
  | 'object'
  | 'readonly'
  /** A key the backend returns that has no metadata entry yet. */
  | 'auto';

export interface SettingMeta {
  group: string;
  subgroup: string;
  type: SettingType;
  unit?: string;
  options?: string[];
  /** config.yaml section an object setting has to be saved under. */
  section?: string;
  fields?: Record<string, 'number' | 'boolean'>;
  /** `restart`: read once at startup, so a saved change waits for a restart. */
  applies?: 'live' | 'restart';
  /** `dangerous`: can lock people out or move data, so saving it is confirmed. */
  risk?: 'normal' | 'dangerous';
}

const SETTINGS = raw.settings as Record<string, SettingMeta>;

export const GROUP_IDS: string[] = raw.groups;
export const DEFAULT_GROUP = GROUP_IDS[0];
/** Where a key without metadata is listed, so it stays editable. */
const FALLBACK_GROUP = 'advanced';

export const TAB_KEYS = orderedTabPlugins.map((p) => p.id) as TabPluginId[];

/** Keys of GET /config that have their own controls, not a generic field. */
export const OWN_SECTION_KEYS = new Set(['tabs', 'mcp_tools', 'mcp_toolsets']);

export function settingMeta(key: string, value?: ConfigValue): SettingMeta {
  const known = SETTINGS[key];
  if (known) return known;
  let type: SettingType = 'auto';
  if (typeof value === 'boolean') type = 'boolean';
  else if (value && typeof value === 'object') type = 'readonly';
  return { group: FALLBACK_GROUP, subgroup: 'other', type };
}

/** Form ids are `key`, or `prefix.name` for tabs, MCP switches and objects. */
export function splitId(id: string): { head: string; name: string | null } {
  const dot = id.indexOf('.');
  if (dot < 0) return { head: id, name: null };
  return { head: id.slice(0, dot), name: id.slice(dot + 1) };
}

export function groupOfId(id: string): string {
  const { head } = splitId(id);
  if (head === 'tabs') return 'pages';
  if (head === 'mcp_tools' || head === 'mcp_toolsets') return 'chat';
  return settingMeta(head).group;
}

/**
 * The page switch that cannot be turned off here: this page is where page
 * switches are turned back on (#11625).
 */
export const LOCKED_TAB: TabPluginId = 'support';

/** Metadata for a form id; tab and MCP switches apply live and are not risky. */
function metaOfId(id: string): SettingMeta | null {
  const { head } = splitId(id);
  if (head === 'tabs' || OWN_SECTION_KEYS.has(head)) return null;
  return settingMeta(head);
}

export function needsRestart(id: string): boolean {
  return metaOfId(id)?.applies === 'restart';
}

export function isDangerous(id: string): boolean {
  return metaOfId(id)?.risk === 'dangerous';
}

/** Keys of a loaded config that belong to `group`, in metadata order. */
export function keysInGroup(
  saved: Record<string, ConfigValue>,
  group: string
): string[] {
  const order = Object.keys(SETTINGS);
  const rank = (key: string) => {
    const index = order.indexOf(key);
    return index < 0 ? order.length : index;
  };
  return Object.keys(saved)
    .filter((key) => !key.includes('.') && !OWN_SECTION_KEYS.has(key))
    .filter((key) => settingMeta(key).group === group)
    .sort((a, b) => rank(a) - rank(b));
}

import type { TFunction } from 'i18next';
import type { TabPluginId } from '../../tabPlugins';
import type { ConfigValue } from '../../utils/configForm';
import { pageName } from './pageNames';
import { splitId } from './settingsMeta';
import { objectFieldLabel, settingLabel } from './settingText';

/** Longest value shown in a change summary before it is cut short. */
const MAX_VALUE_LENGTH = 80;

/** A human name for any form id: a key, a page or MCP switch, or a field. */
export function idLabel(t: TFunction, id: string): string {
  const { head, name } = splitId(id);
  if (name === null) return settingLabel(t, head);
  if (head === 'tabs') return pageName(t, name as TabPluginId);
  if (head === 'mcp_toolsets') {
    return t('support.config.mcpToolset', { name });
  }
  if (head === 'mcp_tools') return name;
  return `${settingLabel(t, head)}: ${objectFieldLabel(t, head, name)}`;
}

/** A value as the change summary shows it. */
export function formatValue(t: TFunction, value: ConfigValue | undefined) {
  if (typeof value === 'boolean') {
    return t(value ? 'support.settings.on' : 'support.settings.off');
  }
  const raw =
    value && typeof value === 'object' ? JSON.stringify(value) : value;
  // Lists are edited one item per line.
  const text = String(raw ?? '')
    .split('\n')
    .map((item) => item.trim())
    .filter(Boolean)
    .join(', ');
  if (!text) return t('support.settings.notSet');
  return text.length > MAX_VALUE_LENGTH
    ? `${text.slice(0, MAX_VALUE_LENGTH - 1)}…`
    : text;
}

import type { TFunction } from 'i18next';
import type { ConfigState } from '../../utils/configForm';
import type { TabPluginId } from '../../tabPlugins';
import { pageName } from './pageNames';
import { GROUP_IDS, keysInGroup, settingMeta, TAB_KEYS } from './settingsMeta';
import { objectFieldLabel, settingHelp, settingLabel } from './settingText';

export interface GroupContents {
  group: string;
  keys: string[];
  tabs: TabPluginId[];
}

export function matchesQuery(query: string, texts: string[]): boolean {
  const haystack = texts.join(' ').toLowerCase();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((word) => haystack.includes(word));
}

function keyTexts(t: TFunction, key: string, group: string): string[] {
  const fields = Object.keys(settingMeta(key).fields ?? {});
  return [
    key,
    settingLabel(t, key),
    settingHelp(t, key),
    t(`support.settings.groups.${group}`),
    ...fields.flatMap((name) => [name, objectFieldLabel(t, key, name)]),
  ];
}

/** Everything in a group, as the group's own view shows it. */
export function groupContents(saved: ConfigState, group: string) {
  return {
    group,
    keys: keysInGroup(saved, group),
    tabs: group === 'pages' ? [...TAB_KEYS] : [],
  };
}

/** Settings and page switches matching every word of `query`, by group. */
export function searchSettings(
  t: TFunction,
  saved: ConfigState,
  query: string
): GroupContents[] {
  return GROUP_IDS.map((group) => {
    const all = groupContents(saved, group);
    return {
      group,
      keys: all.keys.filter((key) =>
        matchesQuery(query, keyTexts(t, key, group))
      ),
      tabs: all.tabs.filter((tab) =>
        matchesQuery(query, [tab, pageName(t, tab)])
      ),
    };
  }).filter((entry) => entry.keys.length + entry.tabs.length > 0);
}

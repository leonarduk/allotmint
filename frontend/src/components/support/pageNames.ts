import type { TFunction } from 'i18next';
import { pageManifestByMode } from '../../routes/registry';
import { TAB_KEYS } from './settingsMeta';
import type { TabPluginId } from '../../tabPlugins';

const MENU_ORDER = [
  'dashboard',
  'insights',
  'goals',
  'preferences',
  'operations',
  'other',
];

export function pageName(t: TFunction, tab: TabPluginId): string {
  return t(`app.modes.${tab}`, { defaultValue: tab });
}

function menuOf(tab: TabPluginId): string {
  return pageManifestByMode[tab]?.menuCategory ?? 'other';
}

/** Page switches under the menu each page appears in. */
export function pagesByMenu(
  tabs: readonly TabPluginId[] = TAB_KEYS
): { menu: string; tabs: TabPluginId[] }[] {
  return MENU_ORDER.map((menu) => ({
    menu,
    tabs: tabs.filter((tab) => menuOf(tab) === menu),
  })).filter((entry) => entry.tabs.length > 0);
}

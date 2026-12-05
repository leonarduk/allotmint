import { useSearchParams } from 'react-router-dom';
import { LOCAL_LOGIN_ANCHOR } from './LocalLoginSetting';
import { DEFAULT_GROUP, GROUP_IDS } from './settingsMeta';

export const VIEWS = ['status', 'settings', 'diagnostics'] as const;
export type View = (typeof VIEWS)[number];

/** Which view, settings group and search `/support?view=&group=&q=` names. */
export function useSupportLocation() {
  const [params, setParams] = useSearchParams();
  // The old deep link opens the setting in its new home.
  const anchored = window.location.hash === `#${LOCAL_LOGIN_ANCHOR}`;
  const requested = params.get('view') ?? (anchored ? 'settings' : 'status');
  const view: View = VIEWS.find((item) => item === requested) ?? 'status';
  const wanted = params.get('group') ?? '';
  const group = GROUP_IDS.includes(wanted) ? wanted : DEFAULT_GROUP;
  const query = params.get('q') ?? '';

  const showView = (next: View) => setParams({ view: next });
  const showGroup = (next: string) =>
    setParams({ view: 'settings', group: next });
  const search = (next: string) =>
    setParams(
      { view: 'settings', group, ...(next ? { q: next } : {}) },
      { replace: true }
    );

  return { view, group, query, showView, showGroup, search };
}

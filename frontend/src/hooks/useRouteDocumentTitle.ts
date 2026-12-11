import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useConfig } from '../ConfigContext';
import { tabbedPage } from '../lib/tabbedPages';
import type { Mode } from '../modes';

export const APP_TITLE = 'AllotMint';

/** Give each route its own `document.title` ("Pension - AllotMint") so
 *  screen-reader and tab users can tell pages apart (#11699). A tab of a tabbed
 *  page is named "<menu entry> – <tab>" (#12053). Falls back to the bare app
 *  title when the mode has no `app.modes.*` label. */
export function useRouteDocumentTitle(mode: Mode): void {
  const { t } = useTranslation();
  const { tabs, disabledTabs } = useConfig();
  const { search } = useLocation();
  useEffect(() => {
    const page = tabbedPage(mode, search, tabs, disabledTabs);
    // A tab on its own menu entry can share its name: say it once.
    const label = page
      ? [...new Set([t(page.menuKey), t(page.tabKey)])].join(' – ')
      : t(`app.modes.${mode}`, { defaultValue: '' });
    document.title = label ? `${label} - ${APP_TITLE}` : APP_TITLE;
  }, [mode, search, tabs, disabledTabs, t]);
}

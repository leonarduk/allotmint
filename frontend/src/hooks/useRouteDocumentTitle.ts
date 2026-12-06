import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

export const APP_TITLE = 'AllotMint';

/** Give each route its own `document.title` ("Pension - AllotMint") so
 *  screen-reader and tab users can tell pages apart (#11699). Falls back to
 *  the bare app title when the mode has no `app.modes.*` label. */
export function useRouteDocumentTitle(mode: string): void {
  const { t } = useTranslation();
  useEffect(() => {
    const label = t(`app.modes.${mode}`, { defaultValue: '' });
    document.title = label ? `${label} - ${APP_TITLE}` : APP_TITLE;
  }, [mode, t]);
}

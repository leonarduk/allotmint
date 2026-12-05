import { useTranslation } from 'react-i18next';
import type { SettingMeta } from './settingsMeta';
import { controlId, settingHelp } from './settingText';

/** Ids of the help and format lines under a control, for aria-describedby. */
export function useDescribedBy(
  key: string,
  meta: SettingMeta
): string | undefined {
  const { t } = useTranslation();
  const ids = [
    settingHelp(t, key) ? `${controlId(key)}-description` : null,
    meta.unit ? `${controlId(key)}-unit` : null,
  ].filter(Boolean);
  return ids.join(' ') || undefined;
}

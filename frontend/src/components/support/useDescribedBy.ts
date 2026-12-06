import { useTranslation } from 'react-i18next';
import type { SettingMeta } from './settingsMeta';
import { controlId, settingHelp } from './settingText';

/** Ids of the help, format and flag lines under a control, for aria-describedby. */
export function useDescribedBy(
  key: string,
  meta: SettingMeta
): string | undefined {
  const { t } = useTranslation();
  const ids = [
    settingHelp(t, key) ? `${controlId(key)}-description` : null,
    meta.unit ? `${controlId(key)}-unit` : null,
    meta.applies === 'restart' ? `${controlId(key)}-restart` : null,
    meta.risk === 'dangerous' ? `${controlId(key)}-dangerous` : null,
  ].filter(Boolean);
  return ids.join(' ') || undefined;
}

import { useTranslation } from 'react-i18next';
import type { SettingMeta } from './settingsMeta';
import { controlId, settingHelp, settingLabel } from './settingText';
import type { SettingsForm } from './useSettingsForm';

export interface FieldProps {
  settingKey: string;
  meta: SettingMeta;
  form: SettingsForm;
}

export function SettingHelp({
  settingKey,
  meta,
}: Pick<FieldProps, 'settingKey' | 'meta'>) {
  const { t } = useTranslation();
  const help = settingHelp(t, settingKey);
  // The raw key stays visible so it can be matched to config.yaml.
  const showKey = settingLabel(t, settingKey) !== settingKey;
  return (
    <>
      {help && (
        <p
          id={`${controlId(settingKey)}-description`}
          className="text-xs opacity-80"
        >
          {help}
        </p>
      )}
      {meta.unit && (
        <p id={`${controlId(settingKey)}-unit`} className="text-xs opacity-80">
          {t(`support.config.units.${meta.unit}`)}
        </p>
      )}
      <SettingFlags settingKey={settingKey} meta={meta} />
      {showKey && <code className="text-xs opacity-60">{settingKey}</code>}
    </>
  );
}

/** Marks settings that wait for a restart or need confirming on save. */
function SettingFlags({
  settingKey,
  meta,
}: Pick<FieldProps, 'settingKey' | 'meta'>) {
  const { t } = useTranslation();
  const flags = [
    meta.applies === 'restart' ? 'restart' : null,
    meta.risk === 'dangerous' ? 'dangerous' : null,
  ].filter((flag): flag is string => flag !== null);
  return (
    <>
      {flags.map((flag) => (
        <p
          key={flag}
          id={`${controlId(settingKey)}-${flag}`}
          className="text-xs font-medium text-amber-700 dark:text-amber-400"
        >
          {t(`support.settings.flags.${flag}`)}
        </p>
      ))}
    </>
  );
}

export function SettingError({ id, form }: { id: string; form: SettingsForm }) {
  const error = form.save?.error;
  if (!error) return null;
  // "trading_agent.rsi_buy" belongs next to that box; "tabs.x" has no box of
  // its own, so it is matched on the key.
  const target = error.field?.includes('.') ? error.field : error.key;
  return target === id ? (
    <p role="alert" className="text-sm text-red-600">
      {error.message}
    </p>
  ) : null;
}

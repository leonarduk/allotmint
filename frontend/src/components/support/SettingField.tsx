import { useTranslation } from 'react-i18next';
import { formatValue } from './changeText';
import LocalLoginSetting from './LocalLoginSetting';
import {
  ObjectControl,
  ReadOnlyControl,
  SelectControl,
  TextControl,
  ThemeControl,
} from './SettingControls';
import { type FieldProps, SettingError, SettingHelp } from './SettingParts';
import { useDescribedBy } from './useDescribedBy';
import { settingMeta } from './settingsMeta';
import type { EnvSource } from './useConfigSources';
import { controlId, settingLabel } from './settingText';
import type { SettingsForm } from './useSettingsForm';

function SwitchField({ settingKey, meta, form }: FieldProps) {
  const { t } = useTranslation();
  const describedBy = useDescribedBy(settingKey, meta);
  return (
    <div>
      <label className="block font-medium">
        <input
          type="checkbox"
          checked={Boolean(form.value(settingKey))}
          onChange={(e) => form.change(settingKey, e.target.checked)}
          aria-describedby={describedBy}
          className="mr-1"
        />
        {settingLabel(t, settingKey)}
      </label>
      <div className="ml-5">
        <SettingHelp settingKey={settingKey} meta={meta} />
      </div>
      <SettingError id={settingKey} form={form} />
    </div>
  );
}

/** Settings made of several controls, which a fieldset names. */
function GroupedField(props: FieldProps) {
  const { t } = useTranslation();
  const { settingKey, meta, form } = props;
  const Control =
    meta.type === 'theme'
      ? ThemeControl
      : meta.type === 'object'
        ? ObjectControl
        : ReadOnlyControl;
  return (
    <fieldset className="min-w-0">
      <legend className="font-medium">{settingLabel(t, settingKey)}</legend>
      <SettingHelp settingKey={settingKey} meta={meta} />
      <Control {...props} />
      <SettingError id={settingKey} form={form} />
    </fieldset>
  );
}

function SingleField(props: FieldProps) {
  const { t } = useTranslation();
  const { settingKey, meta, form } = props;
  const Control = meta.type === 'select' ? SelectControl : TextControl;
  return (
    <div>
      <label htmlFor={controlId(settingKey)} className="block font-medium">
        {settingLabel(t, settingKey)}
      </label>
      <SettingHelp settingKey={settingKey} meta={meta} />
      <Control {...props} />
      <SettingError id={settingKey} form={form} />
    </div>
  );
}

/**
 * A setting an environment variable sets: shown, not edited, since a value
 * saved here would have no effect (#11625).
 */
function EnvSetField({
  settingKey,
  meta,
  form,
  source,
}: FieldProps & { source: EnvSource }) {
  const { t } = useTranslation();
  const id = controlId(settingKey);
  const noteId = `${id}-env`;
  return (
    <div>
      <label htmlFor={id} className="block font-medium">
        {settingLabel(t, settingKey)}
      </label>
      <SettingHelp settingKey={settingKey} meta={meta} />
      <input
        id={id}
        type="text"
        readOnly
        value={formatValue(t, form.value(settingKey))}
        aria-describedby={noteId}
        className="w-full rounded border bg-black/5 px-2 py-1"
      />
      <p
        id={noteId}
        className="text-xs font-medium text-amber-700 dark:text-amber-400"
      >
        {t(
          source.only
            ? 'support.settings.envOnly'
            : 'support.settings.envOverridden',
          {
            variable: source.variable,
          }
        )}
      </p>
    </div>
  );
}

export default function SettingField({
  settingKey,
  form,
}: {
  settingKey: string;
  form: SettingsForm;
}) {
  const meta = settingMeta(settingKey, form.loaded?.saved[settingKey]);
  const props = { settingKey, meta, form };
  const source = form.envSource(settingKey);
  if (source) return <EnvSetField {...props} source={source} />;
  if (meta.type === 'localLogin') return <LocalLoginSetting {...props} />;
  if (meta.type === 'boolean') return <SwitchField {...props} />;
  if (['theme', 'object', 'readonly'].includes(meta.type)) {
    return <GroupedField {...props} />;
  }
  return <SingleField {...props} />;
}

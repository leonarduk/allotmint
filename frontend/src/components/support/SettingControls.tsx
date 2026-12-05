import { useTranslation } from 'react-i18next';
import { controlId, objectFieldLabel, settingLabel } from './settingText';
import { type FieldProps, SettingError } from './SettingParts';
import { useDescribedBy } from './useDescribedBy';
import type { SettingsForm } from './useSettingsForm';

const INPUT_CLASS = 'w-full rounded border px-2 py-1';
const THEMES = ['dark', 'light', 'system'];

export function TextControl({ settingKey, meta, form }: FieldProps) {
  const describedBy = useDescribedBy(settingKey, meta);
  const shared = {
    id: controlId(settingKey),
    'aria-describedby': describedBy,
    value: String(form.value(settingKey) ?? ''),
    className: INPUT_CLASS,
  };
  if (meta.type === 'list') {
    return (
      <textarea
        {...shared}
        rows={3}
        onChange={(e) => form.change(settingKey, e.target.value)}
      />
    );
  }
  return (
    <input
      {...shared}
      type={meta.type === 'time' ? 'time' : 'text'}
      inputMode={meta.type === 'number' ? 'decimal' : undefined}
      onChange={(e) => form.change(settingKey, e.target.value)}
    />
  );
}

export function SelectControl({ settingKey, meta, form }: FieldProps) {
  const { t } = useTranslation();
  const describedBy = useDescribedBy(settingKey, meta);
  const value = String(form.value(settingKey) ?? '');
  const options = meta.options ?? [];
  return (
    <select
      id={controlId(settingKey)}
      aria-describedby={describedBy}
      value={value}
      onChange={(e) => form.change(settingKey, e.target.value)}
      className={INPUT_CLASS}
    >
      {value === '' && <option value="">{t('support.settings.notSet')}</option>}
      {/* A value the file holds but the list doesn't stays selectable. */}
      {value !== '' && !options.includes(value) && (
        <option value={value}>{value}</option>
      )}
      {options.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  );
}

export function ThemeControl({ settingKey, meta, form }: FieldProps) {
  const { t } = useTranslation();
  const describedBy = useDescribedBy(settingKey, meta);
  return (
    <div>
      {THEMES.map((option) => (
        <label key={option} className="mr-3">
          <input
            type="radio"
            name={settingKey}
            value={option}
            checked={form.value(settingKey) === option}
            onChange={() => form.change(settingKey, option)}
            aria-describedby={describedBy}
            className="mr-1"
          />
          {t(`support.config.themeOptions.${option}`, option)}
        </label>
      ))}
    </div>
  );
}

interface ObjectRowProps {
  settingKey: string;
  name: string;
  type: 'number' | 'boolean';
  form: SettingsForm;
}

function ObjectRow({ settingKey, name, type, form }: ObjectRowProps) {
  const { t } = useTranslation();
  const id = `${settingKey}.${name}`;
  const label = objectFieldLabel(t, settingKey, name);
  if (type === 'boolean') {
    return (
      <div>
        <label className="block text-sm">
          <input
            type="checkbox"
            checked={Boolean(form.value(id))}
            onChange={(e) => form.change(id, e.target.checked)}
            className="mr-1"
          />
          {label}
        </label>
        <SettingError id={id} form={form} />
      </div>
    );
  }
  return (
    <div>
      <label htmlFor={controlId(id)} className="block text-sm">
        {label}
      </label>
      <input
        id={controlId(id)}
        type="text"
        inputMode="decimal"
        value={String(form.value(id) ?? '')}
        onChange={(e) => form.change(id, e.target.value)}
        className={INPUT_CLASS}
      />
      <SettingError id={id} form={form} />
    </div>
  );
}

/** One box per entry of an object setting such as `trading_agent`. */
export function ObjectControl({ settingKey, meta, form }: FieldProps) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {Object.entries(meta.fields ?? {}).map(([name, type]) => (
        <ObjectRow
          key={name}
          settingKey={settingKey}
          name={name}
          type={type}
          form={form}
        />
      ))}
    </div>
  );
}

export function ReadOnlyControl({ settingKey, form }: FieldProps) {
  const { t } = useTranslation();
  // A text box would save the object back as a string and reset every setting
  // inside it (#11623).
  return (
    <div role="group" aria-label={settingLabel(t, settingKey)}>
      <p className="text-xs opacity-80">{t('support.config.readOnlyObject')}</p>
      <pre className="overflow-auto whitespace-pre-wrap break-all rounded bg-black/5 p-2 text-xs">
        {JSON.stringify(form.value(settingKey) || null, null, 2)}
      </pre>
    </div>
  );
}

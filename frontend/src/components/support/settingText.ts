import type { TFunction } from 'i18next';

// DOM id for a setting's control, so its label and help can point at it.
export function controlId(id: string): string {
  return `config-param-${id.replace(/[^A-Za-z0-9_-]/g, '-')}`;
}

// A key without a label (one newer than this build) is shown by its own name.
export function settingLabel(t: TFunction, key: string): string {
  return t(`support.config.labels.${key}`, { defaultValue: key });
}

// Unknown keys render no help rather than the raw i18n key.
export function settingHelp(t: TFunction, key: string): string {
  return t(`support.config.descriptions.${key}`, { defaultValue: '' });
}

export function objectFieldLabel(
  t: TFunction,
  key: string,
  name: string
): string {
  return t(`support.config.objectLabels.${key}.${name}`, {
    defaultValue: name,
  });
}

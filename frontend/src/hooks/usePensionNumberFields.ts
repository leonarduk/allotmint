import { useEffect, useState } from 'react';
import type { PensionForecastSettings } from '../api';

// Same ranges the backend accepts for the saved settings.
const NUMBER_FIELD_LIMITS = {
  death_age: { min: 50, max: 120, integer: true },
  retirement_age: { min: 0, max: 100, integer: true },
  state_pension_annual: {
    min: 0,
    max: Number.MAX_SAFE_INTEGER,
    integer: false,
  },
  savings_percent: { min: 0, max: 100, integer: false },
  employer_percent: { min: 0, max: 100, integer: false },
  current_salary_annual: {
    min: 0,
    max: Number.MAX_SAFE_INTEGER,
    integer: false,
  },
  current_expenses_monthly: {
    min: 0,
    max: Number.MAX_SAFE_INTEGER,
    integer: false,
  },
} as const;

export type PensionNumberField = keyof typeof NUMBER_FIELD_LIMITS;

/**
 * Text state for the number inputs, which may hold a value that is not valid
 * yet. Only valid values reach `update`; drafts reset when the owner changes.
 */
export function usePensionNumberFields(
  owner: string,
  settings: PensionForecastSettings,
  update: (patch: PensionForecastSettings) => void
) {
  const [drafts, setDrafts] = useState<
    Partial<Record<PensionNumberField, string>>
  >({});
  useEffect(() => setDrafts({}), [owner]);

  const text = (field: PensionNumberField, fallback: number | undefined) =>
    drafts[field] ?? String(settings[field] ?? fallback ?? '');

  const onInput = (field: PensionNumberField, value: string) => {
    setDrafts((current) => ({ ...current, [field]: value }));
    const { min, max, integer } = NUMBER_FIELD_LIMITS[field];
    const parsed = Number(value);
    // An emptied field goes back to its default; a half-typed one is not saved.
    if (value === '') update({ [field]: undefined });
    else if (
      parsed >= min &&
      parsed <= max &&
      (!integer || Number.isInteger(parsed))
    )
      update({ [field]: parsed });
  };

  return { text, onInput };
}

import { useState } from 'react';
import { isDangerous } from './settingsMeta';
import type { SettingsForm } from './useSettingsForm';

/**
 * Confirmation of a group's risky edits. It holds for those exact values only:
 * changing one of them again needs a fresh confirmation (#11625).
 */
export function useDangerConfirmation(group: string, form: SettingsForm) {
  const risky = form.changedIds(group).filter(isDangerous);
  const signature = JSON.stringify(risky.map((id) => [id, form.value(id)]));
  const [confirmedFor, setConfirmedFor] = useState<string | null>(null);
  // Any change to the risky edits drops the confirmation for good, so undoing
  // an edit and making it again needs a fresh tick.
  if (confirmedFor !== null && confirmedFor !== signature) {
    setConfirmedFor(null);
  }
  const confirmed = risky.length > 0 && confirmedFor === signature;
  return {
    needed: risky.length > 0,
    confirmed,
    blocked: risky.length > 0 && !confirmed,
    setConfirmed: (value: boolean) => setConfirmedFor(value ? signature : null),
  };
}

export type DangerConfirmation = ReturnType<typeof useDangerConfirmation>;

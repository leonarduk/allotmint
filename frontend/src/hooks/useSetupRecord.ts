import { useCallback, useEffect, useState } from 'react';
import {
  getPensionProfile,
  getPensionSettings,
  putPensionSettings,
  type PensionForecastSettings,
  type PensionProfileResponse,
} from '../api';
import type { OwnerSummary } from '../types';

/** What is recorded for the person being set up (#12078). */
export type SetupRecord = {
  owner: string;
  settings: PensionForecastSettings;
  /** Null when no date of birth is recorded. */
  profile: PensionProfileResponse | null;
  /** The saved partner, when they are still a household user; '' otherwise. */
  partner: string;
  partnerSettings?: PensionForecastSettings;
};

const status = (ex: unknown) => (ex as { status?: unknown } | null)?.status;

async function profileOrNull(owner: string) {
  try {
    return await getPensionProfile(owner);
  } catch (ex) {
    // 400: no usable date of birth on record. Anything else is a real failure.
    if (status(ex) === 400) return null;
    throw ex;
  }
}

async function loadRecord(
  owner: string,
  owners: OwnerSummary[]
): Promise<SetupRecord> {
  const [settings, profile] = await Promise.all([
    getPensionSettings(owner),
    profileOrNull(owner),
  ]);
  const partner =
    settings.partner &&
    settings.partner !== owner &&
    owners.some((o) => o.owner === settings.partner)
      ? settings.partner
      : '';
  const partnerSettings = partner
    ? await getPensionSettings(partner)
    : undefined;
  return { owner, settings, profile, partner, partnerSettings };
}

/**
 * Load what is recorded for `owner`; `reload` reads it again after a step
 * saves. `record` is null until it arrives, and never another owner's.
 */
export function useSetupRecord(owner: string, owners: OwnerSummary[] | null) {
  const [record, setRecord] = useState<SetupRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!owner || !owners) return;
    let current = true;
    // Cleared while it reloads, so a step never starts from what was there
    // before a save and then resets what is being typed into it.
    setRecord(null);
    setError(null);
    loadRecord(owner, owners).then(
      (loaded) => current && setRecord(loaded),
      (ex: unknown) => {
        if (current) setError(ex instanceof Error ? ex.message : String(ex));
      }
    );
    return () => {
      current = false;
    };
  }, [owner, owners, version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return {
    record: record?.owner === owner ? record : null,
    error,
    reload,
    version,
  };
}

/**
 * Merge `patch` into `owner`'s saved forecast settings as they are now and
 * save the result. A key set to `undefined` is removed, so it falls back to
 * the page default.
 */
export async function saveSettingsPatch(
  owner: string,
  patch: PensionForecastSettings
): Promise<void> {
  const saved = await getPensionSettings(owner);
  await putPensionSettings(owner, { ...saved, ...patch });
}

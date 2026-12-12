import { useContext, useEffect, useState } from 'react';
import { getPensionSettings } from '../api';
import { RouteContext } from '../RouteContext';
import type { OwnerSummary } from '../types';
import { sanitizeOwners } from '../utils/owners';
import { useDefaultOwner } from './useDefaultOwner';
import { pensionSettingsSaved } from './usePensionSettings';

/**
 * Whether the owner the Dashboard's plan status is shown for has saved any
 * plan inputs (#12190). Null until that is known, including while `owners` is
 * null (not loaded yet); false when it cannot be read, when there is no owner,
 * or when `enabled` is false and nothing is read.
 */
export function useHasSavedPlan(
  owners: OwnerSummary[] | null,
  enabled: boolean
): boolean | null {
  const selectedOwner = useContext(RouteContext)?.selectedOwner;
  const owner = useDefaultOwner(sanitizeOwners(owners ?? []), selectedOwner);
  const [known, setKnown] = useState({ owner: '', saved: false });
  useEffect(() => {
    if (!enabled || !owner) return;
    let current = true;
    // A plan saved just before coming here must be counted.
    void pensionSettingsSaved()
      .then(() => getPensionSettings(owner))
      .then((settings) => Object.keys(settings).length > 0)
      .catch((error: unknown) => {
        console.warn('Could not check for a saved plan', error);
        return false;
      })
      .then((saved) => current && setKnown({ owner, saved }));
    return () => {
      current = false;
    };
  }, [owner, enabled]);
  if (!enabled) return false;
  if (owners === null) return null;
  if (!owner) return false;
  return known.owner === owner ? known.saved : null;
}

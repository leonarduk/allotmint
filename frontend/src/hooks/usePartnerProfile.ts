import { useEffect, useState } from 'react';
import { getPensionProfile, type PensionProfileResponse } from '../api';

/**
 * The partner's age facts, used for their default retirement age and date. A
 * failure leaves them unknown; running the forecast reports the reason.
 */
export function usePartnerProfile(owner: string) {
  const [loaded, setLoaded] = useState<{
    owner: string;
    profile: PensionProfileResponse;
  } | null>(null);
  useEffect(() => {
    if (!owner) return;
    let cancelled = false;
    getPensionProfile(owner)
      .then((profile) => {
        if (!cancelled && profile) setLoaded({ owner, profile });
      })
      .catch((ex: unknown) => {
        console.warn("Could not load the partner's pension profile", ex);
      });
    return () => {
      cancelled = true;
    };
  }, [owner]);
  return loaded?.owner === owner ? loaded.profile : null;
}

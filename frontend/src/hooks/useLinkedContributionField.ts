import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

import { PLANNED_CONTRIBUTION_ID } from '../utils/planLinks';

/**
 * Brings the planned-contribution field into view for a link to it (#12187),
 * once per visit, when `owner`'s saved figures are on screen. `reveal` opens
 * the form section holding it.
 */
export function useLinkedContributionField(
  owner: string,
  loading: boolean,
  reveal: () => void
) {
  const { hash, search, key } = useLocation();
  const done = useRef<string | null>(null);
  useEffect(() => {
    if (hash !== `#${PLANNED_CONTRIBUTION_ID}` || done.current === key) return;
    const wanted = new URLSearchParams(search).get('owner');
    if (!owner || loading || (wanted && wanted !== owner)) return;
    const field = document.getElementById(PLANNED_CONTRIBUTION_ID);
    if (!field) return;
    done.current = key;
    reveal();
    // Opened on the element too, so it has a position to scroll to.
    const section = field.closest('details');
    if (section) section.open = true;
    field.scrollIntoView?.();
    field.querySelector('input')?.focus({ preventScroll: true });
  }, [hash, search, key, owner, loading, reveal]);
}

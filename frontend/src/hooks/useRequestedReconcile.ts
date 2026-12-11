import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';

/** Query parameter naming an account to open statement reconciliation for. */
export const RECONCILE_PARAM = 'reconcile';

/**
 * Acts on a "Reconcile" link (#12075) once: calls `open` with the requested
 * account, then drops the parameter so following the link again works.
 */
export function useRequestedReconcile(open: (account: string) => void) {
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const account = searchParams.get(RECONCILE_PARAM);
    if (!account) return;
    open(account);
    const next = new URLSearchParams(searchParams);
    next.delete(RECONCILE_PARAM);
    setSearchParams(next, { replace: true });
  }, [open, searchParams, setSearchParams]);
}

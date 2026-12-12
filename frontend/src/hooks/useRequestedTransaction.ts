import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';

import {
  ADD_TRANSACTION_PARAM,
  ADD_TRANSACTION_VALUE,
} from '../utils/planLinks';

/**
 * Acts on a "Record what was paid in" link (#12187) once: calls `open` when the
 * selected `account` is loaded and named in the URL, then drops the parameter.
 */
export function useRequestedTransaction(
  account: string | undefined,
  open: () => void
) {
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    if (searchParams.get(ADD_TRANSACTION_PARAM) !== ADD_TRANSACTION_VALUE) {
      return;
    }
    // The page writes the account into the URL itself; wait, or its write and
    // this one would each undo the other.
    const named = searchParams.get('account')?.toLowerCase();
    if (!account || named !== account.toLowerCase()) return;
    open();
    const next = new URLSearchParams(searchParams);
    next.delete(ADD_TRANSACTION_PARAM);
    setSearchParams(next, { replace: true });
  }, [account, open, searchParams, setSearchParams]);
}

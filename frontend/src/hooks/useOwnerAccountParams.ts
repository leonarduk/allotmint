import { useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';

/** An owner and account filter held in `?owner=&account=`, so it can be linked
 *  to and travels with the Asset Mix tabs (#12032). */
export function useOwnerAccountParams() {
  const [params, setParams] = useSearchParams();
  const setOwnerAccount = useCallback(
    (owner: string, account: string) => {
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          for (const [key, value] of Object.entries({ owner, account })) {
            if (value) next.set(key, value);
            else next.delete(key);
          }
          return next;
        },
        { replace: true }
      );
    },
    [setParams]
  );
  return {
    owner: params.get('owner') ?? '',
    account: params.get('account') ?? '',
    setOwnerAccount,
  };
}

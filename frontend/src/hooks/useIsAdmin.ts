import { useEffect, useState } from 'react';
import { getAccess } from '../api';
import { useAuth } from '../AuthContext';

// Last answer per signed-in email, so the menu (remounted on route changes) does
// not drop the Admin dropdown while it asks again.
const lastAnswer = new Map<string, boolean>();

/**
 * Whether the server treats this caller as the deployment admin. False until it
 * says so, and false if it cannot be asked. Only decides what is listed: each
 * admin endpoint does its own check.
 */
export function useIsAdmin(): boolean {
  const key = useAuth().user?.email ?? '';
  const [answer, setAnswer] = useState({
    key,
    isAdmin: lastAnswer.get(key) ?? false,
  });

  useEffect(() => {
    let cancelled = false;
    const record = (isAdmin: boolean) => {
      lastAnswer.set(key, isAdmin);
      if (!cancelled) setAnswer({ key, isAdmin });
    };
    const ask = async () => {
      try {
        record((await getAccess()).is_admin === true);
      } catch (error) {
        console.warn('Could not check admin access', error);
        record(false);
      }
    };
    void ask();
    return () => {
      cancelled = true;
    };
  }, [key]);

  return answer.key === key ? answer.isAdmin : (lastAnswer.get(key) ?? false);
}

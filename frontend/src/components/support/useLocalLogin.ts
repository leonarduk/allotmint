import { useEffect, useMemo, useRef, useState } from 'react';
import { updateConfig } from '../../api';
import { useAuth } from '../../AuthContext';
import { useConfig } from '../../ConfigContext';
import type { OwnerSummary } from '../../types';
import { useUser } from '../../UserContext';
import { useOwners } from './useOwners';

export type LocalLoginStatus = 'idle' | 'saving' | 'saved' | 'error';

interface LoginOption {
  value: string;
  label: string;
  name: string;
  /** What the signed-in user is set to when this owner is picked. */
  identity: string;
}

function toOption(entry: OwnerSummary): LoginOption {
  const email = typeof entry.email === 'string' ? entry.email.trim() : '';
  const name = entry.full_name?.trim() || entry.owner;
  return {
    value: email || entry.owner,
    label: `${name} (${email || entry.owner})`,
    name,
    identity: email || entry.owner,
  };
}

function useLoginOptions(): LoginOption[] {
  const owners = useOwners();
  return useMemo(() => {
    const byLogin = new Map(
      owners
        .filter((entry) => entry?.owner)
        .map(toOption)
        .map((option) => [option.value, option])
    );
    return Array.from(byLogin.values()).sort((a, b) =>
      a.label.localeCompare(b.label)
    );
  }, [owners]);
}

/** Switch the signed-in user to match the saved override. */
function useApplyIdentity(options: LoginOption[]) {
  const { setUser } = useAuth();
  const { setProfile } = useUser();
  return (value: string) => {
    if (!value) {
      setUser(null);
      setProfile(undefined);
      return;
    }
    const option = options.find((item) => item.value === value);
    const identity = {
      email: option?.identity ?? value,
      name: option?.name ?? value,
    };
    setUser(identity);
    setProfile(identity);
  };
}

/** The local login override, which saves as soon as a user is picked. */
export function useLocalLogin(saved: string, onSaved: (value: string) => void) {
  const { refreshConfig } = useConfig();
  const options = useLoginOptions();
  const applyIdentity = useApplyIdentity(options);
  const [selected, setSelected] = useState(saved.trim());
  const [status, setStatus] = useState<LocalLoginStatus>('idle');
  const resetTimer = useRef<number | null>(null);

  const clearTimer = () => {
    if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
  };
  useEffect(() => clearTimer, []);

  async function select(value: string) {
    const trimmed = value.trim();
    setSelected(trimmed);
    setStatus('saving');
    try {
      await updateConfig({ auth: { local_login_email: trimmed || null } });
      onSaved(trimmed);
      await refreshConfig();
      applyIdentity(trimmed);
      setStatus('saved');
    } catch (err) {
      console.error('Failed to update local login override', err);
      setStatus('error');
    } finally {
      clearTimer();
      resetTimer.current = window.setTimeout(() => setStatus('idle'), 2000);
    }
  }

  return { options, selected, status, select };
}

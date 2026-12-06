import { useEffect, useState } from 'react';
import { type ConfigSources, getConfigSources } from '../../api';

export interface EnvSource {
  variable: string;
  /** True when config.yaml is never read for this setting. */
  only: boolean;
}

const NONE: ConfigSources = { overridden: {}, env_only: {} };

/**
 * Which settings an environment variable sets (#11625). Without the list
 * (an older backend, or a failed request) every setting stays editable, as
 * before.
 */
export function useConfigSources() {
  const [sources, setSources] = useState<ConfigSources>(NONE);
  useEffect(() => {
    let active = true;
    getConfigSources()
      .then((result) => {
        if (active) setSources(result);
      })
      .catch((err: unknown) => {
        console.warn('Could not load which settings the environment sets', err);
      });
    return () => {
      active = false;
    };
  }, []);
  return (key: string): EnvSource | null => {
    const only = sources.env_only[key];
    if (only) return { variable: only, only: true };
    const overridden = sources.overridden[key];
    return overridden ? { variable: overridden, only: false } : null;
  };
}

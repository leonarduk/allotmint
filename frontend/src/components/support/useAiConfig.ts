import { useEffect, useState } from 'react';
import { type AiConfig, getAiConfig, updateAiConfig } from '../../api';

type AiError = 'load' | 'save';

/** GET /config/ai, and saving a new choice to it. */
export function useAiConfig() {
  const [config, setConfig] = useState<AiConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<AiError | null>(null);

  useEffect(() => {
    let active = true;
    getAiConfig()
      .then((result) => {
        if (active) setConfig(result);
      })
      .catch((err: unknown) => {
        console.warn('Could not load the AI settings', err);
        if (active) setError('load');
      });
    return () => {
      active = false;
    };
  }, []);

  const save = async (provider: string | null, model: string | null) => {
    setSaving(true);
    setError(null);
    try {
      setConfig(await updateAiConfig(provider, model));
    } catch (err) {
      console.warn('Could not save the AI settings', err);
      setError('save');
    } finally {
      setSaving(false);
    }
  };

  return { config, saving, error, save };
}

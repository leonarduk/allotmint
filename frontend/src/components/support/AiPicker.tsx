import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AiConfig } from '../../api';
import { useAiConfig } from './useAiConfig';

/** Providers whose replies are computed off this machine. */
const CLOUD = new Set(['deepseek', 'bedrock']);
/** Value of the "use the server default" option; model names never are empty. */
const DEFAULT = '';

const optionValue = (provider: string, model: string) =>
  JSON.stringify([provider, model]);

const savedValue = ({ current }: AiConfig) =>
  current.saved ? optionValue(current.provider, current.model) : DEFAULT;

function Availability({ config }: { config: AiConfig }) {
  const { t } = useTranslation();
  return (
    <ul className="list-disc pl-5 text-sm">
      {config.providers.map((provider) => (
        <li key={provider.id}>
          <span className="font-medium">
            {t(`support.ai.providers.${provider.id}`)}
          </span>
          {': '}
          {provider.available
            ? provider.models.join(', ')
            : t(`support.ai.reasons.${provider.reason}`)}
        </li>
      ))}
    </ul>
  );
}

function CurrentAi({ config }: { config: AiConfig }) {
  const { t } = useTranslation();
  const { provider, model, available } = config.current;
  const names = { provider: t(`support.ai.providers.${provider}`), model };
  return (
    <>
      <p className="text-sm">{t('support.ai.current', names)}</p>
      {!available && (
        <p role="alert" className="text-sm text-amber-600">
          {config.providers.some((p) => p.available)
            ? t('support.ai.currentUnavailable')
            : t('support.ai.noneConfigured')}
        </p>
      )}
    </>
  );
}

interface ChooserProps {
  config: AiConfig;
  saving: boolean;
  onSave: (provider: string | null, model: string | null) => void;
}

function Chooser({ config, saving, onSave }: ChooserProps) {
  const { t } = useTranslation();
  const id = useId();
  const [picked, setPicked] = useState<string | null>(null);
  const saved = savedValue(config);
  const choices = config.providers.flatMap((provider) =>
    provider.models.map((model) => ({
      value: optionValue(provider.id, model),
      label: `${t(`support.ai.providers.${provider.id}`)} · ${model}`,
    }))
  );
  const listed = new Set([DEFAULT, ...choices.map((c) => c.value)]);
  // A saved AI that stopped being available is not offered again.
  const value = picked ?? (listed.has(saved) ? saved : DEFAULT);
  if (!choices.length && !config.current.saved) return null;
  const [provider, model] = value ? JSON.parse(value) : [null, null];
  const chosenProvider = provider ?? config.default.provider;
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block font-medium">
        {t('support.ai.label')}
      </label>
      <div className="flex flex-wrap gap-2">
        <select
          id={id}
          value={value}
          onChange={(e) => setPicked(e.target.value)}
          className="min-w-0 rounded border px-2 py-2"
        >
          <option value={DEFAULT}>
            {t('support.ai.defaultOption', {
              provider: t(`support.ai.providers.${config.default.provider}`),
              model: config.default.model,
            })}
          </option>
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={saving || value === saved}
          onClick={() => onSave(provider, model)}
          className="rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-50"
        >
          {t('support.ai.save')}
        </button>
      </div>
      {CLOUD.has(chosenProvider) && (
        <p className="text-sm text-amber-600">{t('support.ai.cloudNotice')}</p>
      )}
    </div>
  );
}

/** Which AI the app uses, what else is configured, and a drop-down to switch. */
export default function AiPicker() {
  const { t } = useTranslation();
  const { config, saving, error, save } = useAiConfig();
  return (
    <div className="space-y-3 rounded border p-3">
      <h4 className="font-semibold">{t('support.ai.title')}</h4>
      {!config && !error && <p className="text-sm">{t('common.loading')}</p>}
      {config && (
        <>
          <CurrentAi config={config} />
          <Chooser config={config} saving={saving} onSave={save} />
          <Availability config={config} />
          <p className="text-sm opacity-80">
            {t('support.ai.usedBy', {
              features: config.features
                .map((feature) => t(`support.ai.features.${feature}`))
                .join(', '),
            })}
          </p>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {t(`support.ai.errors.${error}`)}
        </p>
      )}
    </div>
  );
}

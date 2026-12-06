import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { checkPortfolioHealth, type Finding } from '../api';
import SectionCard from './SectionCard';

const LEVEL_CLASS: Record<string, string> = {
  error: 'text-red-600',
  warning: 'text-orange-600',
};

function useHealthCheck() {
  const { t } = useTranslation();
  const [findings, setFindings] = useState<Finding[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  async function run() {
    setRunning(true);
    setError(null);
    try {
      setFindings((await checkPortfolioHealth()).findings);
    } catch (err) {
      console.error('Portfolio health check failed', err);
      setError(t('support.health.error'));
      setFindings([]);
    } finally {
      setRunning(false);
    }
  }
  return { findings, error, running, run };
}

function Findings({ findings }: { findings: Finding[] }) {
  const { t } = useTranslation();
  const copy = () => {
    navigator.clipboard
      .writeText(JSON.stringify(findings, null, 2))
      .catch((err: unknown) => console.error('Failed to copy report', err));
  };
  return (
    <div className="mt-2 space-y-2">
      <ul>
        {findings.map((finding, index) => (
          <li key={index} className={LEVEL_CLASS[finding.level] ?? ''}>
            {finding.message}
            {finding.suggestion && (
              <div className="text-sm">{finding.suggestion}</div>
            )}
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={copy}
        className="rounded bg-[var(--surface-muted-bg)] px-2 py-1"
      >
        {t('support.health.copyReport')}
      </button>
    </div>
  );
}

export default function PortfolioHealthCard() {
  const { t } = useTranslation();
  const { findings, error, running, run } = useHealthCheck();
  return (
    <SectionCard title={t('support.health.title')} items={findings}>
      <button
        type="button"
        onClick={() => void run()}
        disabled={running}
        className="rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-50"
      >
        {t('support.health.run')}
      </button>
      {error && <p role="alert">{error}</p>}
      {findings.length > 0 && <Findings findings={findings} />}
    </SectionCard>
  );
}

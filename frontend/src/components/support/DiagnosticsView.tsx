import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getLogs } from '../../api';
import SectionCard from '../SectionCard';
import EnvironmentCard from './EnvironmentCard';

function useLogs() {
  const { t } = useTranslation();
  const [logs, setLogs] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setLogs(await getLogs());
    } catch (err) {
      console.error('Failed to load logs', err);
      setLogs('');
      setError(t('support.logs.error'));
    } finally {
      setLoading(false);
    }
  }, [t]);
  useEffect(() => {
    void load();
  }, [load]);
  return { logs, loading, error, load };
}

function LogsCard() {
  const { t } = useTranslation();
  const { logs, loading, error, load } = useLogs();
  return (
    <SectionCard title={t('support.logs.title')} defaultOpen>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="rounded bg-blue-600 px-3 py-1 text-sm font-medium text-white disabled:opacity-50"
        >
          {loading ? t('common.loading') : t('support.logs.refresh')}
        </button>
        {error && (
          <span className="text-sm text-red-600" role="status">
            {error}
          </span>
        )}
      </div>
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded bg-black/5 p-3 text-xs">
        {logs || t('support.logs.empty')}
      </pre>
    </SectionCard>
  );
}

export default function DiagnosticsView() {
  return (
    <div className="space-y-6">
      <LogsCard />
      <EnvironmentCard />
    </div>
  );
}

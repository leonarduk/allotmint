import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getLogs } from '../../api';
import SectionCard from '../SectionCard';
import {
  filterLogLines,
  LOG_LEVELS,
  type LogFilter,
  type LogLevel,
  parseLogLines,
} from './logLines';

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

type CopyState = 'idle' | 'copied' | 'failed';

function useCopy(text: string) {
  // Tied to the text it was for, so a copy that finishes after the filter
  // changed never reports the new lines as copied.
  const [result, setResult] = useState<{ text: string; state: CopyState }>();
  const state: CopyState = result?.text === text ? result.state : 'idle';
  const copy = () => {
    // navigator.clipboard is missing outside secure contexts, e.g. a local
    // install opened over a LAN address.
    if (!navigator.clipboard) {
      setResult({ text, state: 'failed' });
      return;
    }
    navigator.clipboard
      .writeText(text)
      .then(() => setResult({ text, state: 'copied' }))
      .catch((err: unknown) => {
        console.error('Failed to copy logs', err);
        setResult({ text, state: 'failed' });
      });
  };
  return { state, copy };
}

interface ControlsProps {
  filter: LogFilter;
  onFilter: (filter: LogFilter) => void;
}

function LogFilters({ filter, onFilter }: ControlsProps) {
  const { t } = useTranslation();
  return (
    <>
      <label className="text-sm">
        {t('support.logs.filter')}{' '}
        <input
          type="search"
          value={filter.query}
          onChange={(e) => onFilter({ ...filter, query: e.target.value })}
          className="w-40 rounded border px-2 py-1"
        />
      </label>
      <label className="text-sm">
        {t('support.logs.level')}{' '}
        <select
          value={filter.minLevel ?? ''}
          onChange={(e) =>
            onFilter({
              ...filter,
              minLevel: (e.target.value || null) as LogLevel | null,
            })
          }
          className="rounded border px-2 py-1"
        >
          <option value="">{t('support.logs.allLevels')}</option>
          {LOG_LEVELS.map((level) => (
            <option key={level} value={level}>
              {t('support.logs.levelAndAbove', { level })}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}

function CopyButton({ text }: { text: string }) {
  const { t } = useTranslation();
  const { state, copy } = useCopy(text);
  return (
    <>
      <button
        type="button"
        onClick={copy}
        disabled={!text}
        className="rounded border px-3 py-1 text-sm disabled:opacity-50"
      >
        {t('support.logs.copy')}
      </button>
      <span role="status" className="text-sm">
        {state === 'copied' && t('support.logs.copied')}
        {state === 'failed' && t('support.logs.copyFailed')}
      </span>
    </>
  );
}

/** The lines shown, scrolled to the newest each time the logs load. */
function LogOutput({
  text,
  total,
  loaded,
}: {
  text: string;
  total: number;
  /** Changes on each load; filtering alone leaves the scroll position. */
  loaded: string;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [loaded]);
  let content = text;
  if (!total) content = t('support.logs.empty');
  else if (!text) content = t('support.logs.noMatches');
  return (
    <pre
      ref={ref}
      tabIndex={0}
      aria-label={t('support.logs.title')}
      className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded bg-black/5 p-3 text-xs"
    >
      {content}
    </pre>
  );
}

export default function LogsCard() {
  const { t } = useTranslation();
  const { logs, loading, error, load } = useLogs();
  const [filter, setFilter] = useState<LogFilter>({
    query: '',
    minLevel: null,
  });
  const lines = useMemo(() => parseLogLines(logs), [logs]);
  const shown = useMemo(
    () =>
      filterLogLines(lines, filter)
        .map((line) => line.text)
        .join('\n'),
    [lines, filter]
  );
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
        <LogFilters filter={filter} onFilter={setFilter} />
        <CopyButton text={shown} />
        {error && (
          <span className="text-sm text-red-600" role="status">
            {error}
          </span>
        )}
      </div>
      <LogOutput text={shown} total={lines.length} loaded={logs} />
    </SectionCard>
  );
}

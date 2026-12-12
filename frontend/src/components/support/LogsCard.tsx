import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getLogs } from '../../api';
import SectionCard from '../SectionCard';
import {
  filterLogLines,
  LOG_LEVELS,
  type LogFilter,
  type LogLevel,
  type LogLine,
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
      {(['slow', 'errors'] as const).map((quick) => (
        <button
          key={quick}
          type="button"
          aria-pressed={filter.quick === quick}
          onClick={() =>
            onFilter({
              ...filter,
              quick: filter.quick === quick ? null : quick,
            })
          }
          className={`rounded border px-3 py-1 text-sm ${
            filter.quick === quick ? 'bg-blue-600 text-white' : ''
          }`}
        >
          {t(`support.logs.quick.${quick}`)}
        </button>
      ))}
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

const COLUMNS = [
  ['time', 'time'],
  ['level', 'level'],
  ['event', 'event'],
  ['path', 'path'],
  ['status', 'status'],
  ['durationMs', 'duration'],
  ['message', 'message'],
] as const;

function LogRow({ line }: { line: LogLine }) {
  const [open, setOpen] = useState(false);
  const { record } = line;
  return (
    <>
      <tr
        className="cursor-pointer border-t align-top hover:bg-black/5"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        {record ? (
          COLUMNS.map(([key]) => (
            <td key={key} className="px-2 py-1 break-all">
              {record[key]}
            </td>
          ))
        ) : (
          <td colSpan={COLUMNS.length} className="px-2 py-1 break-all">
            {line.text}
          </td>
        )}
      </tr>
      {open && record && (
        <tr>
          <td colSpan={COLUMNS.length}>
            <pre className="whitespace-pre-wrap break-all bg-black/5 p-2">
              {line.text}
            </pre>
          </td>
        </tr>
      )}
    </>
  );
}

/** The lines shown as a table, scrolled to the newest each time the logs load. */
function LogOutput({
  lines,
  total,
  loaded,
}: {
  lines: LogLine[];
  total: number;
  /** Changes on each load; filtering alone leaves the scroll position. */
  loaded: string;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [loaded]);
  const message = lines.length
    ? null
    : t(total ? 'support.logs.noMatches' : 'support.logs.empty');
  return (
    <div
      ref={ref}
      tabIndex={0}
      aria-label={t('support.logs.title')}
      className="max-h-80 overflow-auto rounded bg-black/5 text-xs"
    >
      {message && <p className="p-3">{message}</p>}
      {!message && (
        <table className="w-full text-left">
          <thead>
            <tr>
              {COLUMNS.map(([key, label]) => (
                <th key={key} className="px-2 py-1">
                  {t(`support.logs.col.${label}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <LogRow key={line.index} line={line} />
            ))}
          </tbody>
        </table>
      )}
    </div>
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
  const visible = useMemo(() => filterLogLines(lines, filter), [lines, filter]);
  const shown = useMemo(
    () => visible.map((line) => line.text).join('\n'),
    [visible]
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
      <LogOutput lines={visible} total={lines.length} loaded={logs} />
    </SectionCard>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  getDataSources,
  type DataFeed,
  type DataSourcesReport,
  type FeedState,
} from '../api';
import tableStyles from '../styles/table.module.css';

const STATE_CLASS: Record<FeedState, string> = {
  ok: 'text-green-600',
  stale: 'text-amber-600',
  failing: 'text-red-600',
  cooling_down: 'text-amber-600',
  disabled: 'text-[var(--surface-muted-color)]',
  not_configured: 'text-[var(--surface-muted-color)]',
  never_run: 'text-[var(--surface-muted-color)]',
  not_tracked: 'text-[var(--surface-muted-color)]',
  unknown: 'text-amber-600',
};

// Pages the report links to, by path, with the menu label of each.
const ACTION_LABELS: Record<string, string> = {
  '/bots': 'app.modes.bots',
  '/dataadmin': 'app.modes.dataadmin',
  '/support': 'app.modes.support',
};

const formatTime = (value: string) => new Date(value).toLocaleString();

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span className="text-[var(--surface-muted-color)]">{label}:</span>{' '}
      {value}
    </div>
  );
}

function KeyCell({ feed }: { feed: DataFeed }) {
  const { t } = useTranslation();
  if (feed.configured === null) return <>{t('dataSources.noKey')}</>;
  return (
    <>
      <div>
        {t(feed.configured ? 'dataSources.configured' : 'dataSources.missing')}
      </div>
      <div className="text-[var(--surface-muted-color)] break-words">
        {feed.requires}
      </div>
    </>
  );
}

function ResultsCell({ feed }: { feed: DataFeed }) {
  const { t } = useTranslation();
  if (feed.state === 'not_tracked') return <>{t('dataSources.notRecorded')}</>;
  const time = (value: string | null) =>
    value ? formatTime(value) : t('dataSources.never');
  return (
    <>
      <Detail
        label={t('dataSources.lastAttempt')}
        value={time(feed.last_attempt)}
      />
      <Detail
        label={t('dataSources.lastSuccess')}
        value={time(feed.last_success)}
      />
      {feed.last_failure && (
        <>
          <Detail
            label={t('dataSources.lastFailure')}
            value={formatTime(feed.last_failure)}
          />
          <div className="text-[var(--surface-muted-color)] break-words">
            {feed.last_error}
          </div>
        </>
      )}
      {feed.consecutive_failures > 0 && (
        <div>
          {t('dataSources.failureStreak', { total: feed.consecutive_failures })}
        </div>
      )}
    </>
  );
}

function SignalsCell({ feed }: { feed: DataFeed }) {
  const { t } = useTranslation();
  const run = feed.last_bot_run;
  return (
    <>
      {feed.newest_data && (
        <Detail label={t('dataSources.newestData')} value={feed.newest_data} />
      )}
      {feed.cooldown_seconds > 0 && (
        <div>
          {t('dataSources.cooldown', {
            minutes: Math.ceil(feed.cooldown_seconds / 60),
          })}
        </div>
      )}
      {feed.quota_limit !== null && (
        <div>
          {t('dataSources.quota', {
            used: feed.quota_used,
            limit: feed.quota_limit,
          })}
        </div>
      )}
      {run && (
        <Detail
          label={t('dataSources.lastRun')}
          value={`${run.status}, ${formatTime(run.started_at)}`}
        />
      )}
    </>
  );
}

function FeedRow({ feed }: { feed: DataFeed }) {
  const { t } = useTranslation();
  const actionLabel = feed.action_path
    ? ACTION_LABELS[feed.action_path]
    : undefined;
  return (
    <tr className="border-t align-top">
      <th scope="row" className="p-2 text-left">
        <div>{feed.name}</div>
        <div className="font-normal text-[var(--surface-muted-color)]">
          {feed.supplies}
        </div>
      </th>
      <td className={`p-2 font-semibold ${STATE_CLASS[feed.state]}`}>
        {t(`dataSources.state.${feed.state}`)}
        {feed.disabled_reason && (
          <div className="font-normal">
            {t(`dataSources.reason.${feed.disabled_reason}`)}
          </div>
        )}
      </td>
      <td className="p-2">
        <KeyCell feed={feed} />
      </td>
      <td className="p-2">
        <div>{feed.refreshed_by}</div>
        {actionLabel && feed.action_path && (
          <Link className="underline" to={feed.action_path}>
            {t(actionLabel)}
          </Link>
        )}
      </td>
      <td className="p-2">
        <ResultsCell feed={feed} />
      </td>
      <td className="p-2">
        <SignalsCell feed={feed} />
      </td>
    </tr>
  );
}

const COLUMNS = ['feed', 'state', 'key', 'refresh', 'results', 'signals'];

function FeedTable({ feeds }: { feeds: DataFeed[] }) {
  const { t } = useTranslation();
  return (
    <div className={tableStyles.scrollContainer}>
      <table className={`${tableStyles.table} text-sm`}>
        <thead>
          <tr>
            {COLUMNS.map((column) => (
              <th key={column} scope="col" className="p-2 text-left">
                {t(`dataSources.columns.${column}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {feeds.map((feed) => (
            <FeedRow key={feed.id} feed={feed} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function useDataSources() {
  const [report, setReport] = useState<DataSourcesReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notAuthorized, setNotAuthorized] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await getDataSources());
    } catch (e) {
      if ((e as { status?: number })?.status === 403) setNotAuthorized(true);
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return { report, error, notAuthorized, loading, load };
}

export default function DataSources() {
  const { t } = useTranslation();
  const { report, error, notAuthorized, loading, load } = useDataSources();

  if (notAuthorized) {
    return (
      <div className="container mx-auto max-w-6xl p-4" role="alert">
        <p>{t('dataSources.notAuthorized')}</p>
      </div>
    );
  }

  return (
    <div className="container mx-auto max-w-6xl p-4">
      <h2 className="mb-2 text-xl md:text-2xl">{t('app.modes.datasources')}</h2>
      <p className="mb-3 text-[var(--surface-muted-color)]">
        {t('dataSources.intro')}
      </p>
      <button
        type="button"
        className="mb-3"
        onClick={() => void load()}
        disabled={loading}
      >
        {t('dataSources.reload')}
      </button>
      {loading && <p>{t('common.loading')}</p>}
      {error && (
        <p className="text-red-600" role="alert">
          {t('dataSources.loadError')} {error}
        </p>
      )}
      {report?.offline_mode && (
        <p className="mb-3">{t('dataSources.offline')}</p>
      )}
      {report && <FeedTable feeds={report.feeds} />}
    </div>
  );
}

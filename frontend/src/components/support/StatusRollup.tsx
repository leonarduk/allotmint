import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { getBots, getDataQualityIssuesScan, getDataSources } from '../../api';
import { botsNeedingAttention, failingFeeds, issueCounts } from './rollup';

type Loaded<T> = { data: T } | { error: string } | null;

function useLoaded<T>(load: () => Promise<T>): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>(null);
  useEffect(() => {
    let cancelled = false;
    load().then(
      (data) => !cancelled && setState({ data }),
      (err: unknown) =>
        !cancelled &&
        setState({ error: err instanceof Error ? err.message : String(err) })
    );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return state;
}

function Row({
  to,
  label,
  state,
  detail,
}: {
  to: string;
  label: string;
  state: Loaded<unknown>;
  detail: string;
}) {
  const { t } = useTranslation();
  return (
    <li className="space-y-0.5">
      <Link to={to} className="text-blue-500 hover:underline">
        {label}
      </Link>
      <p className="text-sm text-[var(--surface-muted-color)]">
        {state === null
          ? t('support.rollup.loading')
          : 'error' in state
            ? t('support.rollup.unavailable', { reason: state.error })
            : detail}
      </p>
    </li>
  );
}

export default function StatusRollup() {
  const { t } = useTranslation();
  const feeds = useLoaded(() => getDataSources());
  const bots = useLoaded(() => getBots());
  const quality = useLoaded(() => getDataQualityIssuesScan());

  const failing =
    feeds && 'data' in feeds ? failingFeeds(feeds.data.feeds) : [];
  const botIssues =
    bots && 'data' in bots
      ? botsNeedingAttention(bots.data)
      : { failed: [], stuck: [], overdue: [], distinct: 0 };
  const counts =
    quality && 'data' in quality
      ? issueCounts(quality.data.data.issues)
      : { high: 0, medium: 0, low: 0, other: 0 };

  return (
    <section aria-label={t('support.rollup.title')} className="space-y-2">
      <h2 className="text-lg font-semibold">{t('support.rollup.title')}</h2>
      <ul className="space-y-3">
        <Row
          to="/data-sources"
          label={t('app.modes.datasources')}
          state={feeds}
          detail={
            failing.length
              ? t('support.rollup.feedsFailing', {
                  count: failing.length,
                  names: failing.map((f) => f.name).join(', '),
                })
              : t('support.rollup.feedsOk')
          }
        />
        <Row
          to="/bots"
          label={t('app.modes.bots')}
          state={bots}
          detail={
            botIssues.distinct
              ? t('support.rollup.bots', {
                  count: botIssues.distinct,
                  failed: botIssues.failed.length,
                  stuck: botIssues.stuck.length,
                  overdue: botIssues.overdue.length,
                })
              : t('support.rollup.botsOk')
          }
        />
        <Row
          to="/data-quality"
          label={t('app.modes.dataquality')}
          state={quality}
          detail={
            counts.high + counts.medium + counts.low + counts.other
              ? t('support.rollup.quality', counts)
              : quality && 'data' in quality && quality.data.warming
                ? t('support.rollup.qualityWarming')
                : t('support.rollup.qualityOk')
          }
        />
      </ul>
    </section>
  );
}

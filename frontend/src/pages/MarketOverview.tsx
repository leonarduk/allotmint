import { useEffect, useRef, useState } from 'react';
import LoadingStatus from '../components/skeletons/LoadingStatus';
import ChartSkeleton from '../components/skeletons/ChartSkeleton';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { TFunction } from 'i18next';
import { getMarketIndexes, getMarketOverview } from '../api';
import type {
  IndexPerformance,
  MarketOverview as MarketOverviewData,
  MarketPeriod,
} from '../types';
import EmptyState from '../components/EmptyState';
import SectorPerformance from '../components/market/SectorPerformance';
import PeriodToggle from '../components/market/PeriodToggle';
import { usePeriodLabel } from '../components/market/periods';
import {
  changeColor,
  formatIndexLevel,
  formatLatestAsOf,
  formatPctTick,
} from '../components/market/chartFormat';
import { formatPublishedAt } from '../lib/date';
import { isIndexSymbol } from '../lib/researchSymbol';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  Cell,
} from 'recharts';

// A missing change must not read as a flat "0.00%" day: a null bar has zero
// height, exactly like a genuine 0% move, so the tooltip and a note under the
// chart call it out as missing instead (#7176).
const hasChange = (change: unknown): change is number =>
  typeof change === 'number' && Number.isFinite(change);

export const IndexTooltip = ({ active, payload, label }: any) => {
  const { t } = useTranslation();
  if (active && payload && payload.length) {
    const { value, change } = payload[0].payload;
    return (
      <div className="rounded border bg-[var(--surface-card-bg)] p-2 text-sm shadow text-[var(--surface-card-color)]">
        <p className="font-semibold">{label}</p>
        <p>{t('market.tooltipLevel', { value: formatIndexLevel(value) })}</p>
        <p>
          {hasChange(change)
            ? t('market.tooltipChange', { value: change.toFixed(2) })
            : t('market.tooltipChangeNoData', {
                defaultValue: 'Change: no data',
              })}
        </p>
      </div>
    );
  }
  return null;
};

function IndexChart({
  indexes,
}: {
  indexes: Record<string, IndexPerformance>;
}) {
  const { t } = useTranslation();
  const indexData = Object.entries(indexes).map(
    ([name, { value, change, symbol }]) => ({ name, value, change, symbol }),
  );
  const asOf = formatLatestAsOf(indexes);
  const missingChange = indexData
    .filter((row) => !hasChange(row.change))
    .map((row) => row.name);
  return (
    <>
      {asOf && (
        <p className="mb-2 text-sm text-[var(--surface-muted-color)]">
          {t('market.asOf', { date: asOf, defaultValue: 'As of {{date}}' })}
        </p>
      )}
      <ResponsiveContainer width="100%" height={300}>
        <BarChart data={indexData}>
          <XAxis dataKey="name" />
          <YAxis tickFormatter={formatPctTick} />
          <Tooltip content={<IndexTooltip />} />
          <Bar dataKey="change">
            {indexData.map((entry) => (
              <Cell key={entry.name} fill={changeColor(entry.change)} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      {missingChange.length > 0 && (
        <p className="mt-1 text-sm text-[var(--surface-muted-color)]">
          {t('market.noChangeData', {
            names: missingChange.join(', '),
            defaultValue: 'No % change data for: {{names}}',
          })}
        </p>
      )}
      <table className="mt-4 w-full text-left">
        <thead>
          <tr>
            <th>{t('market.index', { defaultValue: 'Index' })}</th>
            <th>{t('market.level', { defaultValue: 'Level' })}</th>
            <th>{t('market.changePct', { defaultValue: '% Change' })}</th>
          </tr>
        </thead>
        <tbody>
          {indexData.map((row) => (
            <tr key={row.name}>
              <td>
                {row.symbol && isIndexSymbol(row.symbol) ? (
                  <Link
                    to={`/research/${encodeURIComponent(row.symbol)}`}
                    className="text-blue-500 hover:underline"
                  >
                    {row.name}
                  </Link>
                ) : (
                  row.name
                )}
              </td>
              <td>{formatIndexLevel(row.value)}</td>
              <td
                className={
                  row.change !== undefined && row.change !== null
                    ? row.change >= 0
                      ? 'text-green-600'
                      : 'text-red-600'
                    : undefined
                }
              >
                {row.change !== undefined && row.change !== null
                  ? `${row.change.toFixed(2)}%`
                  : '-'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

// Say why the feed is empty rather than one bare "No headlines available",
// which read the same for a missing provider key as for a quiet day (#7788).
function headlinesEmptyMessage(
  status: MarketOverviewData['headlines_status'],
  t: TFunction,
): string {
  if (status === 'quota_exhausted') {
    return t('market.headlinesQuotaExhausted', {
      defaultValue:
        "No headlines: the news provider's request quota is used up. Try again later.",
    });
  }
  if (status === 'unavailable') {
    return t('market.headlinesUnavailable', {
      defaultValue:
        'No headlines: no news source responded. Check the news provider configuration (e.g. ALPHA_VANTAGE_KEY) or try again later.',
    });
  }
  return t('market.noHeadlines', { defaultValue: 'No headlines available' });
}

export default function MarketOverview() {
  const { t } = useTranslation();
  const [data, setData] = useState<MarketOverviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState<MarketPeriod>('1D');
  // null while a period's indexes load; the overview seeds the 1D set.
  const [indexes, setIndexes] = useState<Record<
    string,
    IndexPerformance
  > | null>(null);
  const [indexError, setIndexError] = useState<string | null>(null);
  const indexRequest = useRef<AbortController | null>(null);
  const periodLabel = usePeriodLabel(period);

  useEffect(() => {
    // Sectors are loaded per region by <SectorPerformance />.
    getMarketOverview({ includeSectors: false })
      .then((overview) => {
        setData(overview);
        setIndexes(overview.indexes);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
    return () => indexRequest.current?.abort();
  }, []);

  const selectPeriod = (next: MarketPeriod) => {
    setPeriod(next);
    indexRequest.current?.abort();
    const controller = new AbortController();
    indexRequest.current = controller;
    // Drop the previous period's bars so they aren't shown under the new label.
    setIndexes(null);
    setIndexError(null);
    getMarketIndexes(next, controller.signal)
      .then((res) => {
        // A response that resolved before the abort must not overwrite the
        // newer period's bars.
        if (controller.signal.aborted) return;
        setIndexes(res.indexes);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setIndexError(e instanceof Error ? e.message : String(e));
      });
  };

  const pageHeading = t('app.modes.market', { defaultValue: 'Market Overview' });
  if (loading) {
    return (
      <div className="container mx-auto p-4">
        <h2 className="mb-4 text-xl md:text-2xl">{pageHeading}</h2>
        <LoadingStatus label={t('common.loading')}>
          <ChartSkeleton height={320} />
        </LoadingStatus>
      </div>
    );
  }
  if (error) {
    return (
      <div className="container mx-auto p-4">
        <h2 className="mb-4 text-xl md:text-2xl">{pageHeading}</h2>
        <p className="text-red-500">{error}</p>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="container mx-auto p-4">
        <h2 className="mb-4 text-xl md:text-2xl">{pageHeading}</h2>
      </div>
    );
  }

  return (
    <div className="container mx-auto p-4">
      <h2 className="mb-4 text-xl md:text-2xl">{pageHeading}</h2>

      <PeriodToggle value={period} onChange={selectPeriod} />
      {/* Sector ETFs/baskets reinvest dividends; Yahoo's index tickers are
          price indices, so the two charts are on different bases. */}
      <p className="mb-4 text-sm text-[var(--surface-muted-color)]">
        {t('market.returnBasisNote', {
          defaultValue:
            'Sector changes include reinvested dividends (total return); index changes are price only.',
        })}
      </p>

      <div className="mb-8">
        {/* The bars plot % change, not raw level (#7106) -- heading must say
            so, or this is #2541's mislabelled axis all over again. The raw
            levels are still available in the table below. */}
        <h2 className="mb-2 text-xl">
          {`${t('market.indexChange', { defaultValue: 'Index % Change' })} (${periodLabel})`}
        </h2>
        {indexError && <p className="text-red-500">{indexError}</p>}
        {!indexError && !indexes && (
          <LoadingStatus label={t('common.loading')}>
            <ChartSkeleton height={320} />
          </LoadingStatus>
        )}
        {!indexError && indexes && <IndexChart indexes={indexes} />}
      </div>

      <SectorPerformance period={period} periodLabel={periodLabel} />

      <div>
        <h2 className="mb-2 text-xl">
          {t('market.latestHeadlines', { defaultValue: 'Latest Headlines' })}
        </h2>
        {data.headlines.length === 0 ? (
          <EmptyState message={headlinesEmptyMessage(data.headlines_status, t)} />
        ) : (
          <ul className="list-disc pl-4">
            {data.headlines.map((h, idx) => {
              const age = formatPublishedAt(h.published_at);
              return (
                <li key={idx}>
                  <a
                    href={h.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-blue-500 hover:underline"
                  >
                    {h.headline}
                  </a>
                  {age && (
                    <span
                      className="ml-2 text-sm text-[var(--surface-muted-color)]"
                      title={h.published_at ?? undefined}
                    >
                      — {age}
                    </span>
                  )}
                  {h.stale && (
                    <span
                      className="ml-2 rounded bg-yellow-100 px-1.5 py-0.5 text-xs font-medium text-yellow-800"
                      title={t('market.staleHeadlineTooltip', {
                        defaultValue:
                          'This headline is from a cache that has not refreshed recently; live news fetches may be failing or rate-limited.',
                      })}
                    >
                      {t('market.staleHeadline', { defaultValue: 'Stale' })}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

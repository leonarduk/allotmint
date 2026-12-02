import { Fragment, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Link } from 'react-router-dom';
import { getInstrumentAllocation, refreshInstrumentLookThrough } from '../api';
import type {
  InstrumentAllocation,
  LookThroughExposure,
  LookThroughHolding,
  LookThroughOtherPart,
} from '../types';
import { percent } from '../lib/money';
import { foldWeightRows, lookThroughSourceName } from '../lib/lookThrough';
import { useConfig } from '../ConfigContext';
import surfaceStyles from '../styles/surface.module.css';

const BAR_COLOR = '#8884d8';

const cell = { padding: '0.35rem 0.5rem' } as const;
const numCell = {
  ...cell,
  textAlign: 'right' as const,
  whiteSpace: 'nowrap' as const,
};

/** Label / bar / percentage rows, largest first, for a country or sector breakdown (#9974). */
export function WeightBars({
  title,
  rows: allRows,
}: {
  title: string;
  rows: { label: string; weight_pct: number }[];
}) {
  const { t } = useTranslation();
  const rows = foldWeightRows(allRows, (count) =>
    t('lookThrough.otherRows', { count })
  );
  const max = Math.max(...rows.map((r) => r.weight_pct), 0);
  return (
    <div className={surfaceStyles.surfaceCard}>
      <h3 className={surfaceStyles.surfaceCardTitle}>{title}</h3>
      <table
        aria-label={title}
        style={{ width: '100%', borderCollapse: 'collapse' }}
      >
        <tbody>
          {rows.map((row) => (
            <tr key={row.label}>
              <th
                scope="row"
                style={{
                  ...cell,
                  textAlign: 'left',
                  fontWeight: 500,
                  paddingLeft: 0,
                }}
              >
                {row.label}
              </th>
              <td style={{ ...cell, width: '45%' }} aria-hidden="true">
                <div
                  style={{
                    height: '0.6rem',
                    borderRadius: '0.3rem',
                    background: BAR_COLOR,
                    width: `${max > 0 ? Math.max((row.weight_pct / max) * 100, 1) : 0}%`,
                  }}
                />
              </td>
              <td style={{ ...numCell, paddingRight: 0, fontWeight: 600 }}>
                {percent(row.weight_pct, 1)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Formats a look-through £ value, or under relative view its share of the
 * look-through total so the note and table don't disclose wealth (#10022).
 */
function useLookThroughFormat(
  format: (value: number) => string,
  totalValue: number
): (value: number) => string {
  const { relativeViewEnabled } = useConfig();
  if (!relativeViewEnabled) return format;
  return (value) => percent(totalValue > 0 ? (value / totalValue) * 100 : 0, 1);
}

const holdingName = (h: LookThroughHolding, t: TFunction) =>
  h.kind === 'other'
    ? t('lookThrough.otherInFunds')
    : h.kind === 'rest'
      ? t('lookThrough.smallerHoldings', { count: h.count ?? 0 })
      : h.kind === 'cash'
        ? t('lookThrough.cash')
        : h.name;

const otherPartLabel = (part: LookThroughOtherPart, t: TFunction) =>
  part.grouped
    ? t('lookThrough.otherPartGrouped', { ticker: part.ticker })
    : part.remaining_count != null
      ? t('lookThrough.otherPartCount', {
          ticker: part.ticker,
          count: part.remaining_count,
        })
      : t('lookThrough.otherPartListed', {
          ticker: part.ticker,
          listed: part.listed_count,
        });

/** The "other in funds" row's per-fund remainders, shown when it is expanded (#11484). */
function OtherBreakdownRows({
  parts,
  format,
  label,
}: {
  parts: LookThroughOtherPart[];
  format: (value: number) => string;
  label?: (part: LookThroughOtherPart) => string;
}) {
  const { t } = useTranslation();
  return (
    <>
      {parts.map((part) => (
        <tr
          key={part.ticker}
          data-testid="look-through-other-part"
          style={{ fontSize: '0.9em', opacity: 0.85 }}
        >
          <td style={{ ...cell, paddingLeft: '1.5rem' }} title={part.name}>
            {label ? label(part) : otherPartLabel(part, t)}
          </td>
          <td style={numCell}>{format(part.value_gbp)}</td>
          <td style={numCell}>{percent(part.weight_pct)}</td>
          <td style={numCell}>—</td>
          <td style={numCell}>{format(part.value_gbp)}</td>
          <td style={{ ...cell, fontSize: '0.85em' }}>
            <Link to={`/research/${encodeURIComponent(part.ticker)}`}>
              {part.ticker}
            </Link>
          </td>
        </tr>
      ))}
    </>
  );
}

/** Name cell of a holding row; the "other in funds" row gets a toggle for its per-fund split (#11484). */
function HoldingNameCell({
  holding,
  expanded,
  onToggle,
}: {
  holding: LookThroughHolding;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const isRest = holding.kind === 'rest';
  const parts = isRest ? holding.sources : (holding.other_breakdown ?? []);
  const tickerLink = holding.ticker ? (
    <>
      {' '}
      <Link
        to={`/research/${encodeURIComponent(holding.ticker)}`}
        style={{ fontSize: '0.85em' }}
      >
        ({holding.ticker})
      </Link>
    </>
  ) : null;
  if ((holding.kind !== 'other' && !isRest) || parts.length === 0) {
    return (
      <td style={cell}>
        {holdingName(holding, t)}
        {tickerLink}
      </td>
    );
  }
  return (
    <td style={cell}>
      {holdingName(holding, t)}
      <div>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="text-sm underline"
          style={{
            background: 'none',
            border: 'none',
            padding: 0,
            color: 'inherit',
            cursor: 'pointer',
          }}
        >
          {expanded
            ? t('lookThrough.otherHideByFund')
            : t('lookThrough.otherShowByFund', { count: parts.length })}
        </button>
      </div>
    </td>
  );
}

/** Underlying holdings across direct shares and funds, with where each exposure comes from (#9974). */
export function LookThroughHoldingsTable({
  holdings,
  format: formatValue,
  totalValue,
}: {
  holdings: LookThroughHolding[];
  format: (value: number) => string;
  totalValue: number;
}) {
  const { t } = useTranslation();
  const format = useLookThroughFormat(formatValue, totalValue);
  const [otherExpanded, setOtherExpanded] = useState(false);
  const [restExpanded, setRestExpanded] = useState(false);
  return (
    <div style={{ overflowX: 'auto' }}>
      <table
        aria-label={t('lookThrough.holdingsTitle')}
        style={{ width: '100%', borderCollapse: 'collapse' }}
      >
        <thead>
          <tr>
            <th style={{ ...cell, textAlign: 'left' }}>
              {t('lookThrough.holding')}
            </th>
            <th style={numCell}>{t('lookThrough.total')}</th>
            <th style={numCell}>{t('lookThrough.weight')}</th>
            <th style={numCell}>{t('lookThrough.direct')}</th>
            <th style={numCell}>{t('lookThrough.viaFunds')}</th>
            <th style={{ ...cell, textAlign: 'left' }}>
              {t('lookThrough.heldThrough')}
            </th>
          </tr>
        </thead>
        <tbody>
          {holdings.map((h) => (
            <Fragment key={h.key}>
              <tr style={{ borderTop: '1px solid rgba(128,128,128,0.25)' }}>
                <HoldingNameCell
                  holding={h}
                  expanded={h.kind === 'rest' ? restExpanded : otherExpanded}
                  onToggle={() =>
                    h.kind === 'rest'
                      ? setRestExpanded((v) => !v)
                      : setOtherExpanded((v) => !v)
                  }
                />
                <td style={{ ...numCell, fontWeight: 600 }}>
                  {format(h.value_gbp)}
                </td>
                <td style={numCell}>{percent(h.weight_pct)}</td>
                <td style={numCell}>
                  {h.direct_value_gbp ? format(h.direct_value_gbp) : '—'}
                </td>
                <td style={numCell}>
                  {h.via_funds_value_gbp ? format(h.via_funds_value_gbp) : '—'}
                </td>
                <td style={{ ...cell, fontSize: '0.85em' }}>
                  {/* Expanded, the per-fund rows below name each fund. */}
                  {h.kind === 'cash' ||
                  (h.kind === 'other' && otherExpanded) ||
                  (h.kind === 'rest' && restExpanded)
                    ? '—'
                    : h.sources.map((s, i) => (
                        <span key={s.ticker}>
                          {i > 0 && ', '}
                          <Link
                            to={`/research/${encodeURIComponent(s.ticker)}`}
                          >
                            {s.ticker}
                          </Link>
                        </span>
                      ))}
                </td>
              </tr>
              {h.kind === 'other' && otherExpanded && h.other_breakdown && (
                <OtherBreakdownRows parts={h.other_breakdown} format={format} />
              )}
              {h.kind === 'rest' && restExpanded && (
                <OtherBreakdownRows
                  parts={h.sources.map((s) => ({
                    ticker: s.ticker,
                    name: s.ticker,
                    value_gbp: s.value_gbp,
                    weight_pct:
                      totalValue > 0 ? (s.value_gbp / totalValue) * 100 : 0,
                    listed_count: 0,
                    holdings_count: null,
                    remaining_count: null,
                    grouped: false,
                  }))}
                  format={format}
                  label={(part) => part.ticker}
                />
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Which funds were looked through (with data dates) and which were not (#9974). */
export function LookThroughCoverageNote({
  coverage,
  format: formatValue,
  totalValue,
}: {
  coverage: LookThroughExposure['coverage'];
  format: (value: number) => string;
  totalValue: number;
}) {
  const { t } = useTranslation();
  const format = useLookThroughFormat(formatValue, totalValue);
  const dates = coverage.funds
    .map((f) => f.as_of)
    .filter((d): d is string => !!d)
    .sort();
  return (
    <div
      className="mb-4 text-sm text-[var(--surface-muted-color)]"
      data-testid="look-through-coverage"
    >
      <p>
        {t('lookThrough.coverage', {
          funds: coverage.funds.length,
          value: format(coverage.looked_through_value_gbp),
          from: dates[0] ?? '—',
          to: dates[dates.length - 1] ?? '—',
        })}
      </p>
      {coverage.not_covered.length > 0 && (
        <p className="text-amber-700" data-testid="look-through-not-covered">
          {t('lookThrough.notCovered', {
            value: format(coverage.not_covered_value_gbp),
            tickers: coverage.not_covered.map((f) => f.ticker).join(', '),
          })}
        </p>
      )}
    </div>
  );
}

const sourceName = (source: string | null, t: (key: string) => string) =>
  lookThroughSourceName(source, t('lookThrough.manualSource'));

function AllocationSummary({ data }: { data: InstrumentAllocation }) {
  const { t } = useTranslation();
  if (data.kind === 'fund') {
    return (
      <p
        className={surfaceStyles.surfaceMuted}
        data-testid="instrument-allocation-source"
      >
        {t('lookThrough.fundSource', {
          date: data.as_of ?? '—',
          holdings: data.holdings_count ?? '—',
        })}
      </p>
    );
  }
  const key =
    data.kind === 'security'
      ? 'lookThrough.singleSecurity'
      : data.kind === 'cash'
        ? 'lookThrough.cashInstrument'
        : 'lookThrough.fundUncovered';
  return (
    <p
      className={surfaceStyles.surfaceMuted}
      data-testid="instrument-allocation-source"
    >
      {t(key)}
    </p>
  );
}

/** Where a fund's data came from, when it was fetched, and a button to fetch it again now. */
function SourceAndRefresh({
  data,
  refreshing,
  status,
  onRefresh,
}: {
  data: InstrumentAllocation;
  refreshing: boolean;
  status: { ok: boolean; text: string } | null;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: '0.75rem',
      }}
      data-testid="instrument-allocation-provenance"
    >
      {data.source && (
        <span className={surfaceStyles.surfaceMuted}>
          {t('lookThrough.sourceLabel')}:{' '}
          {data.source_url ? (
            <a href={data.source_url} target="_blank" rel="noopener noreferrer">
              {sourceName(data.source, t)}
            </a>
          ) : (
            sourceName(data.source, t)
          )}
          {' · '}
          {t('lookThrough.lastUpdated', { date: data.fetched ?? '—' })}
        </span>
      )}
      <button type="button" onClick={onRefresh} disabled={refreshing}>
        {refreshing ? t('lookThrough.refreshing') : t('lookThrough.refresh')}
      </button>
      {status && (
        <span
          role="status"
          style={{ color: status.ok ? undefined : '#c2410c' }}
        >
          {status.text}
        </span>
      )}
    </div>
  );
}

function TopHoldingsCard({ data }: { data: InstrumentAllocation }) {
  const { t } = useTranslation();
  const covered = data.top_holdings.reduce((sum, h) => sum + h.weight_pct, 0);
  return (
    <div className={surfaceStyles.surfaceCard} style={{ gridColumn: '1 / -1' }}>
      <h3 className={surfaceStyles.surfaceCardTitle}>
        {t('lookThrough.topHoldings')}
      </h3>
      <table
        aria-label={t('lookThrough.topHoldings')}
        style={{ width: '100%', borderCollapse: 'collapse' }}
      >
        <thead>
          <tr>
            <th style={{ ...cell, textAlign: 'left', paddingLeft: 0 }}>
              {t('lookThrough.holding')}
            </th>
            <th style={{ ...cell, textAlign: 'left' }}>
              {t('lookThrough.country')}
            </th>
            <th style={{ ...cell, textAlign: 'left' }}>
              {t('lookThrough.sector')}
            </th>
            <th style={{ ...numCell, paddingRight: 0 }}>
              {t('lookThrough.weight')}
            </th>
          </tr>
        </thead>
        <tbody>
          {data.top_holdings.map((h) => (
            <tr
              key={`${h.isin ?? ''}-${h.name}`}
              style={{ borderTop: '1px solid rgba(128,128,128,0.25)' }}
            >
              <td style={{ ...cell, paddingLeft: 0 }}>{h.name}</td>
              <td style={cell}>{h.country ?? '—'}</td>
              <td style={cell}>{h.sector ?? '—'}</td>
              <td style={{ ...numCell, paddingRight: 0 }}>
                {percent(h.weight_pct)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {data.kind === 'fund' && covered < 99.5 && (
        <p
          className={surfaceStyles.surfaceMuted}
          style={{ marginTop: '0.5rem' }}
        >
          {t('lookThrough.topHoldingsCovered', { pct: percent(covered, 1) })}
        </p>
      )}
    </div>
  );
}

/** The Research page's Allocation tab: where an instrument's money is invested (#9974). */
export function InstrumentAllocationPanel({ ticker }: { ticker: string }) {
  const { t } = useTranslation();
  const [data, setData] = useState<InstrumentAllocation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshStatus, setRefreshStatus] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  const handleRefresh = () => {
    setRefreshing(true);
    setRefreshStatus(null);
    refreshInstrumentLookThrough(ticker)
      .then((result) => {
        setData(result.allocation);
        setRefreshStatus(
          result.updated
            ? {
                ok: true,
                text: t('lookThrough.refreshUpdated', {
                  source: sourceName(result.allocation.source, t),
                }),
              }
            : { ok: false, text: t('lookThrough.refreshNotCovered') }
        );
      })
      .catch((e) =>
        setRefreshStatus({
          ok: false,
          text: t('lookThrough.refreshFailed', {
            message: e instanceof Error ? e.message : String(e),
          }),
        })
      )
      .finally(() => setRefreshing(false));
  };

  useEffect(() => {
    if (!ticker) return;
    setRefreshStatus(null);
    const controller = new AbortController();
    setData(null);
    setError(null);
    getInstrumentAllocation(ticker, controller.signal)
      .then(setData)
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : String(e));
      });
    return () => controller.abort();
  }, [ticker]);

  if (error) return <div style={{ color: 'red' }}>{error}</div>;
  if (!data) return <div>{t('app.loading')}</div>;
  return (
    <div>
      <AllocationSummary data={data} />
      {data.note && (
        <p
          className={surfaceStyles.surfaceMuted}
          data-testid="instrument-allocation-note"
        >
          {data.note}
        </p>
      )}
      {(data.kind === 'fund' || data.kind === 'fund_uncovered') && (
        <SourceAndRefresh
          data={data}
          refreshing={refreshing}
          status={refreshStatus}
          onRefresh={handleRefresh}
        />
      )}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: '1rem',
          marginTop: '0.75rem',
        }}
      >
        <WeightBars title={t('lookThrough.countries')} rows={data.countries} />
        <WeightBars title={t('lookThrough.sectors')} rows={data.sectors} />
        {data.top_holdings.length > 0 && <TopHoldingsCard data={data} />}
      </div>
    </div>
  );
}

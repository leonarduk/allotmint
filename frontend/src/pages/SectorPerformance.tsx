import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getGroupInstruments } from '../api';
import { InstrumentTable } from '../components/InstrumentTable';
import TableSkeleton from '../components/skeletons/TableSkeleton';
import { MAX_INSTRUMENT_CATALOGUE_ROWS } from '../constants/renderLimits';
import { useLiveQuotes } from '../hooks/useLiveQuotes';
import {
  downloadInstrumentsCsv,
  printInstrumentsPdf,
} from '../lib/instrumentExports';
import { isCashInstrument } from '../lib/instruments';
import { applyLiveQuotesToInstruments } from '../lib/liveValuation';
import type { InstrumentSummary } from '../types';
import { DEFAULT_GROUP_SLUG, isDefaultGroupSlug } from '../utils/groups';

interface Props {
  /** Group whose holdings are listed. */
  group?: string;
  /** Narrows the holdings to one owner. */
  owner?: string | null;
}

function useGroupHoldings(group: string, owner: string | null) {
  const [instruments, setInstruments] = useState<InstrumentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError(null);
    const request = owner
      ? getGroupInstruments(group, { owner })
      : getGroupInstruments(group);
    request
      .then((rows) => current && setInstruments(rows))
      .catch((e) => current && setError(String(e)))
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [group, owner]);

  return { instruments, loading, error };
}

/** The same valuation the Dashboard shows (#11691). */
function useLiveInstruments(instruments: InstrumentSummary[]) {
  const tickers = useMemo(
    () =>
      instruments
        .filter(
          (r) =>
            !isCashInstrument({
              instrument_type: r.instrument_type,
              ticker: r.ticker,
            })
        )
        .map((r) => r.ticker),
    [instruments]
  );
  const quotes = useLiveQuotes(tickers);
  return useMemo(
    () => applyLiveQuotesToInstruments(instruments, quotes),
    [instruments, quotes]
  );
}

function ExportButtons({
  instruments,
  label,
}: {
  instruments: InstrumentSummary[];
  label: string;
}) {
  const { t } = useTranslation();
  const className =
    'rounded btn-outline px-3 py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-400';
  return (
    <div className="mb-4 rounded-lg border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] p-3">
      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--surface-muted-color)]">
        {t('app.exportInstruments')}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => downloadInstrumentsCsv(instruments, label)}
          aria-label={t('app.exportInstrumentsCsvAria')}
          className={className}
        >
          {t('app.exportCsv')}
        </button>
        <button
          type="button"
          onClick={() => printInstrumentsPdf(instruments, label)}
          aria-label={t('app.exportInstrumentsPdfAria')}
          className={className}
        >
          {t('app.exportPdf')}
        </button>
      </div>
    </div>
  );
}

/**
 * The Performance by sector tab of the Portfolio performance page (#12003):
 * holdings grouped by sector, with returns over several periods.
 */
export default function SectorPerformance({
  group = DEFAULT_GROUP_SLUG,
  owner = null,
}: Props) {
  const { t } = useTranslation();
  const { instruments, loading, error } = useGroupHoldings(group, owner);
  const live = useLiveInstruments(instruments);
  // Render-only cap: never mutate the full instruments state.
  const visible = useMemo(
    () => live.slice(0, MAX_INSTRUMENT_CATALOGUE_ROWS),
    [live]
  );
  // The group portfolio's as_of, identical on every row: the Dashboard's date.
  const pricingDate = instruments.find((r) => r.pricing_date)?.pricing_date;

  return (
    <div className="py-4">
      {isDefaultGroupSlug(group) && instruments.length > 0 && (
        <ExportButtons instruments={instruments} label={owner ?? group} />
      )}
      {pricingDate && (
        <p
          className="mb-2 text-sm text-[var(--summary-card-label)]"
          data-testid="instrument-pricing-as-of"
        >
          {t('group.pricingAsOf', { date: pricingDate })}
        </p>
      )}
      {error && <p style={{ color: 'red' }}>{error}</p>}
      {loading ? (
        <TableSkeleton rows={8} columns={6} label={t('app.loading')} />
      ) : (
        <>
          <InstrumentTable rows={visible} />
          {instruments.length > MAX_INSTRUMENT_CATALOGUE_ROWS && (
            <p className="mt-2 text-xs text-[var(--surface-muted-color)]">
              {t('app.instrumentCatalogueTruncated', {
                shown: MAX_INSTRUMENT_CATALOGUE_ROWS.toLocaleString(),
                total: instruments.length.toLocaleString(),
                defaultValue: `Showing first ${MAX_INSTRUMENT_CATALOGUE_ROWS.toLocaleString()} of ${instruments.length.toLocaleString()} instruments.`,
              })}
            </p>
          )}
        </>
      )}
    </div>
  );
}

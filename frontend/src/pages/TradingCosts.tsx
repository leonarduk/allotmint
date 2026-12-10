import { useCallback, useMemo } from 'react';
import LoadingStatus from '../components/skeletons/LoadingStatus';
import ChartSkeleton from '../components/skeletons/ChartSkeleton';
import { useTranslation } from 'react-i18next';
import { getTradingCosts } from '../api';
import {
  CoverageSection,
  NotCoveredSection,
  PlatformSection,
  TotalsSection,
  TradesSection,
} from '../components/TradingCostSections';
import {
  HOUSEHOLD,
  lastTwelveMonths,
  mergeReports,
} from '../lib/tradingCostsHousehold';
import { money } from '../lib/money';
import { useFetch } from '../hooks/useFetch';
import type { TradingCostReport } from '../tradingCostTypes';
import type { OwnerSummary } from '../types';
import { createOwnerDisplayLookup } from '../utils/owners';

interface Props {
  /** Every known owner. */
  owners: OwnerSummary[];
  /** One owner's costs; otherwise everyone, narrowed to `members` if given. */
  owner?: string;
  members?: string[];
  /** What to call a selection of several owners, when it is not everyone. */
  groupName?: string;
}

function selectedOwners({ owners, owner, members }: Props): string[] {
  if (owner) return [owner];
  const wanted = members && new Set(members.map((m) => m.toLowerCase()));
  return owners
    .map((o) => o.owner)
    .filter((id) => !wanted || wanted.has(id.toLowerCase()));
}

/** One owner's report, or several owners' merged into one (#11690). */
function useCostReport(ids: string[], owners: OwnerSummary[]) {
  // A string, so a new array with the same owners does not refetch.
  const key = ids.join('\n');
  const fetchReports = useCallback(
    () => Promise.all(key.split('\n').map((id) => getTradingCosts(id))),
    [key]
  );
  const reports = useFetch<TradingCostReport[]>(
    fetchReports,
    [fetchReports],
    key !== ''
  );
  const data = useMemo(() => {
    if (!reports.data) return null;
    if (reports.data.length === 1) return reports.data[0];
    return mergeReports(reports.data, createOwnerDisplayLookup(owners));
  }, [reports.data, owners]);
  return { data, loading: reports.loading, error: reports.error };
}

function Report({ data, scope }: { data: TradingCostReport; scope: string }) {
  const { t } = useTranslation();
  const merged = data.owner === HOUSEHOLD;
  const last = lastTwelveMonths(
    data.trades,
    data.today,
    data.account_charges_last_12_months_gbp ?? 0
  );
  return (
    <>
      <p data-testid="trading-costs-scope">
        {t('tradingCosts.scope', { scope, today: data.today })}
      </p>
      <p data-testid="trading-costs-last12">
        {t('tradingCosts.last12', {
          total:
            last.total === null
              ? t('tradingCosts.unknown')
              : money(last.total, 'GBP'),
          trades: last.trades,
          unknown: last.unknown,
        })}
      </p>
      {merged && <p>{t('tradingCosts.householdNoPlatforms')}</p>}
      <CoverageSection report={data} />
      <TotalsSection report={data} />
      {!merged && <PlatformSection report={data} />}
      <TradesSection report={data} />
      <NotCoveredSection report={data} />
    </>
  );
}

/** The Trading costs tab of the Portfolio performance page. */
export default function TradingCosts(props: Props) {
  const { t } = useTranslation();
  const { owners, groupName } = props;
  const ids = selectedOwners(props);
  const report = useCostReport(ids, owners);
  const scope =
    ids.length === 1
      ? (createOwnerDisplayLookup(owners).get(ids[0]) ?? ids[0])
      : (groupName ?? t('owner.all'));

  return (
    <div className="py-4">
      {/* The tab link names the view; the heading keeps the outline. */}
      <h2 className="sr-only">{t('tradingCosts.title')}</h2>
      <p>{t('tradingCosts.description')}</p>
      {/* A group none of whose members is a known owner has nothing to fetch. */}
      {owners.length > 0 && ids.length === 0 && (
        <p>{t('tradingCosts.noOwners')}</p>
      )}
      {report.error && (
        <p role="alert">
          {t('tradingCosts.error', { message: report.error.message })}
        </p>
      )}
      {report.loading && (
        <LoadingStatus label={t('tradingCosts.loading')}>
          <ChartSkeleton height={240} />
        </LoadingStatus>
      )}
      {report.data && <Report data={report.data} scope={scope} />}
    </div>
  );
}

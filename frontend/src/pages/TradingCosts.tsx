import { useCallback, useEffect, useState } from 'react';
import LoadingStatus from '../components/skeletons/LoadingStatus';
import ChartSkeleton from '../components/skeletons/ChartSkeleton';
import { useTranslation } from 'react-i18next';
import { getOwners, getTradingCosts } from '../api';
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
import { useDefaultOwner } from '../hooks/useDefaultOwner';
import { useFetch } from '../hooks/useFetch';
import type { TradingCostReport } from '../tradingCostTypes';
import type { OwnerSummary } from '../types';
import { createOwnerDisplayLookup, sanitizeOwners } from '../utils/owners';

export default function TradingCosts() {
  const { t } = useTranslation();
  const [owners, setOwners] = useState<OwnerSummary[]>([]);
  const [picked, setPicked] = useState('');
  const [ownersError, setOwnersError] = useState<string | null>(null);

  useEffect(() => {
    getOwners()
      .then((os) => {
        setOwners(sanitizeOwners(os));
      })
      .catch((e) => setOwnersError(e instanceof Error ? e.message : String(e)));
  }, []);

  // Household by default when there is more than one owner (#11690); otherwise the
  // shared default (#11698): the signed-in user's own owner.
  const defaultOwner = useDefaultOwner(owners, picked);
  const owner = picked || (owners.length > 1 ? HOUSEHOLD : defaultOwner);
  const fetchReport = useCallback(
    () =>
      owner === HOUSEHOLD
        ? Promise.all(owners.map((o) => getTradingCosts(o.owner))).then(
            mergeReports
          )
        : getTradingCosts(owner),
    [owner, owners]
  );
  const report = useFetch<TradingCostReport>(
    fetchReport,
    [fetchReport],
    Boolean(owner)
  );
  const names = createOwnerDisplayLookup(owners);
  const error = ownersError ?? report.error?.message;

  return (
    <div className="container mx-auto p-4">
      <h2>{t('tradingCosts.title')}</h2>
      <p>{t('tradingCosts.description')}</p>
      <label>
        {t('tradingCosts.owner')}{' '}
        <select value={owner} onChange={(e) => setPicked(e.target.value)}>
          {owners.length > 1 && (
            <option value={HOUSEHOLD}>{t('tradingCosts.household')}</option>
          )}
          {owners.map((o) => (
            <option key={o.owner} value={o.owner}>
              {names.get(o.owner) ?? o.owner}
            </option>
          ))}
        </select>
      </label>
      {error && (
        <p role="alert">{t('tradingCosts.error', { message: error })}</p>
      )}
      {report.loading && (
        <LoadingStatus label={t('tradingCosts.loading')}>
          <ChartSkeleton height={240} />
        </LoadingStatus>
      )}
      {report.data && (
        <>
          <p data-testid="trading-costs-scope">
            {t('tradingCosts.scope', {
              scope:
                owner === HOUSEHOLD
                  ? t('tradingCosts.household')
                  : (names.get(owner) ?? owner),
              today: report.data.today,
            })}
          </p>
          {(() => {
            const last = lastTwelveMonths(
              report.data.trades,
              report.data.today,
              report.data.account_charges_last_12_months_gbp ?? 0
            );
            return (
              <p data-testid="trading-costs-last12">
                {t('tradingCosts.last12', {
                  total:
                    last.total === null
                      ? t('tradingCosts.unknown')
                      : `£${last.total.toFixed(2)}`,
                  trades: last.trades,
                  unknown: last.unknown,
                })}
              </p>
            );
          })()}
          {owner === HOUSEHOLD && <p>{t('tradingCosts.householdNoPlatforms')}</p>}
          <CoverageSection report={report.data} />
          <TotalsSection report={report.data} />
          {owner !== HOUSEHOLD && <PlatformSection report={report.data} />}
          <TradesSection report={report.data} />
          <NotCoveredSection report={report.data} />
        </>
      )}
    </div>
  );
}

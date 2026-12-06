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

  // Shared default (#11698): picked owner, else the signed-in user's own owner.
  const owner = useDefaultOwner(owners, picked);
  const fetchReport = useCallback(() => getTradingCosts(owner), [owner]);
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
          <CoverageSection report={report.data} />
          <TotalsSection report={report.data} />
          <PlatformSection report={report.data} />
          <TradesSection report={report.data} />
          <NotCoveredSection report={report.data} />
        </>
      )}
    </div>
  );
}

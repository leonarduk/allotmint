import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { getDividends, getGroupPortfolio, getPortfolio } from '../api';
import type { Transaction } from '../types';
import { useFetch } from '../hooks/useFetch';
import { useHoldingRisk } from '../hooks/useHoldingRisk';
import { useReportingCurrency } from '../hooks/useReportingCurrency';
import {
  holdingsFromAccounts,
  marketValuesFromAccounts,
  summariseDividends,
  totalReturnsFromAccounts,
  yieldsFromAccounts,
  type CurrencyAmounts,
  type DividendPeriod,
} from '../lib/dividends';
import {
  nextSort,
  sortHoldingRows,
  sortPeriodRows,
  type HoldingSortKey,
  type PeriodSortKey,
  type SortState,
} from '../lib/dividendSort';
import { percent } from '../lib/money';
import { isLinkableSymbol } from '../lib/researchSymbol';
import SortableHeader from '../components/SortableHeader';
import ExportCsvButton from '../components/ExportCsvButton';
import {
  holdingCsvHeaders,
  holdingCsvRows,
  periodCsvRows,
} from '../lib/dividendCsv';
import { ResearchLink } from '../components/ResearchLink';
import DividendAttribution from '../components/DividendAttribution';
import {
  DividendRiskCells,
  DividendRiskNote,
} from '../components/DividendRisk';
import { DEFAULT_GROUP_SLUG } from '../utils/groups';
import tableStyles from '../styles/table.module.css';

const GROUPINGS: DividendPeriod[] = ['taxYear', 'year', 'month'];
/** Query parameter holding the grouping, so a link restores the same view. */
const PERIOD_PARAM = 'dividendPeriod';

/** The grouping in the URL, or the default for a missing or unknown value. */
function usePeriodParam(): [DividendPeriod, (next: DividendPeriod) => void] {
  const [params, setParams] = useSearchParams();
  const raw = params.get(PERIOD_PARAM);
  const period = GROUPINGS.find((p) => p === raw) ?? GROUPINGS[0];
  const setPeriod = (next: DividendPeriod) =>
    setParams(
      (current) => {
        const updated = new URLSearchParams(current);
        if (next === GROUPINGS[0]) updated.delete(PERIOD_PARAM);
        else updated.set(PERIOD_PARAM, next);
        return updated;
      },
      { replace: true }
    );
  return [period, setPeriod];
}

const direction = <K extends string>(
  sort: SortState<K> | null,
  key: K
): 'ascending' | 'descending' | null => {
  if (sort?.key !== key) return null;
  return sort.asc ? 'ascending' : 'descending';
};

interface Props {
  /** One owner's dividends; empty for everyone in `group`. */
  owner?: string;
  group?: string;
  /** The group's members, when it is not the whole household. */
  members?: string[];
}

/** The Dividends tab of the Portfolio performance page (#12003). */
export default function Dividends({
  owner = '',
  group = DEFAULT_GROUP_SLUG,
  members,
}: Props) {
  const { t, i18n } = useTranslation();
  const reporting = useReportingCurrency();
  const [period, setPeriod] = usePeriodParam();

  const [periodSort, setPeriodSort] = useState<SortState<PeriodSortKey>>({
    key: 'period',
    asc: false,
  });
  const [holdingSort, setHoldingSort] =
    useState<SortState<HoldingSortKey> | null>(null);

  // A string, so a new array with the same members does not refetch.
  const memberKey = members?.join('\n').toLowerCase() ?? null;
  const fetchDividends = useCallback(async () => {
    const rows = await getDividends(owner ? { owner } : undefined);
    if (memberKey === null) return rows;
    const wanted = new Set(memberKey.split('\n'));
    return rows.filter((row) => wanted.has(row.owner.toLowerCase()));
  }, [owner, memberKey]);
  // Held tickers let the page list holdings that have never paid, so "no
  // history" is shown as such rather than as a zero amount.
  const fetchHoldings = useCallback(async () => {
    const { accounts } = owner
      ? await getPortfolio(owner)
      : await getGroupPortfolio(group);
    return {
      names: holdingsFromAccounts(accounts),
      marketValues: marketValuesFromAccounts(accounts),
      yields: yieldsFromAccounts(accounts),
      totalReturns: totalReturnsFromAccounts(accounts),
    };
  }, [owner, group]);
  const dividends = useFetch<Transaction[]>(fetchDividends, [fetchDividends]);
  const holdings = useFetch(fetchHoldings, [fetchHoldings]);

  const risk = useHoldingRisk(holdings.data?.names.keys() ?? []);

  const summary = useMemo(
    () =>
      summariseDividends(dividends.data ?? [], {
        period,
        holdings: holdings.data?.names,
        marketValues: holdings.data?.marketValues,
        yields: holdings.data?.yields,
        totalReturns: holdings.data?.totalReturns,
        risks: risk.risks,
      }),
    [dividends.data, holdings.data, period, risk.risks]
  );

  // Numbers and dates start largest/newest first; names start A to Z.
  const periodHeader = (key: PeriodSortKey) => ({
    direction: direction(periodSort, key),
    onSort: () => setPeriodSort((current) => nextSort(current, key, false)),
  });
  const holdingHeader = (key: HoldingSortKey) => ({
    direction: direction(holdingSort, key),
    onSort: () =>
      setHoldingSort((current) => nextSort(current, key, key === 'ticker')),
  });

  // `paidIn` holds the currencies with real history: a window with no
  // payments then reads as a true zero, while no history at all reads "—".
  const formatAmounts = (
    amounts: CurrencyAmounts,
    paidIn: CurrencyAmounts = amounts
  ) => {
    const entries = Object.keys(amounts).length
      ? Object.entries(amounts)
      : Object.keys(paidIn).map((currency): [string, number] => [currency, 0]);
    if (!entries.length) return t('dividends.none');
    return entries
      .map(([currency, amount]) => reporting.format(amount, currency))
      .join(' + ');
  };

  // The rows as sorted on screen: the tables and their CSV share them.
  const periodRows = sortPeriodRows(summary.periods, periodSort);
  const holdingRows = sortHoldingRows(summary.holdings, holdingSort);
  const csvFormat = {
    t,
    language: i18n.language,
    amounts: formatAmounts,
    money: (gbp: number) => reporting.format(gbp, 'GBP'),
  };

  return (
    <div className="py-4">
      <p>{t('dividends.description')}</p>

      <div
        style={{
          display: 'flex',
          gap: '1rem',
          flexWrap: 'wrap',
          margin: '1rem 0',
        }}
      >
        <label>
          {t('dividends.period')}{' '}
          <select
            value={period}
            onChange={(e) => setPeriod(e.target.value as DividendPeriod)}
          >
            {GROUPINGS.map((p) => (
              <option key={p} value={p}>
                {t(`dividends.periods.${p}`)}
              </option>
            ))}
          </select>
        </label>
      </div>

      {dividends.error && (
        <div>
          <p role="alert" style={{ color: 'red' }}>
            {dividends.error.message}
          </p>
          <button type="button" onClick={dividends.refetch}>
            {t('common.retry')}
          </button>
        </div>
      )}
      {dividends.loading ? (
        <p>{t('common.loading')}</p>
      ) : (
        <>
          <dl style={{ display: 'flex', gap: '2rem', flexWrap: 'wrap' }}>
            <div>
              <dt>{t('dividends.trailing12m')}</dt>
              <dd
                data-testid="dividends-trailing-12m"
                style={{ fontSize: '1.5rem', margin: 0 }}
              >
                {formatAmounts(summary.trailing12m, summary.total)}
              </dd>
            </div>
            <div>
              <dt>{t('dividends.allTime')}</dt>
              <dd
                data-testid="dividends-total"
                style={{ fontSize: '1.5rem', margin: 0 }}
              >
                {formatAmounts(summary.total)}
              </dd>
            </div>
          </dl>
          {summary.skippedNoAmount > 0 && (
            <p role="note" data-testid="dividends-skipped">
              {t('dividends.skippedNoAmount', {
                count: summary.skippedNoAmount,
              })}
            </p>
          )}

          {summary.attributionOnly > 0 && (
            <p role="note" data-testid="dividends-attribution-only">
              {t(
                'dividends.attributionOnlyNote',
                'Holdings marked est. include estimated dividends whose cash is already counted in "Not linked to a holding" (your broker\'s income transfers), so they are not added to the totals twice.'
              )}
            </p>
          )}

          {summary.payments === 0 ? (
            <p>{t('dividends.empty')}</p>
          ) : (
            <>
              <h3 style={{ marginTop: '1.5rem' }}>{t('dividends.byPeriod')}</h3>
              <ExportCsvButton
                filename="dividends-by-period"
                label={t('dividends.byPeriod')}
                headers={[
                  t(`dividends.periods.${period}`),
                  t('dividends.payments'),
                  t('dividends.received'),
                ]}
                rows={periodCsvRows(periodRows, csvFormat)}
              />
              <div className={`${tableStyles.scrollContainer} relative`}>
                <table className={tableStyles.table}>
                  <thead>
                    <tr>
                      <SortableHeader {...periodHeader('period')}>
                        {t(`dividends.periods.${period}`)}
                      </SortableHeader>
                      <SortableHeader {...periodHeader('payments')} right>
                        {t('dividends.payments')}
                      </SortableHeader>
                      <SortableHeader {...periodHeader('amounts')} right>
                        {t('dividends.received')}
                      </SortableHeader>
                    </tr>
                  </thead>
                  <tbody>
                    {periodRows.map((row) => (
                      <tr key={row.period}>
                        <td className={tableStyles.cell}>
                          {row.period || t('dividends.undated')}
                        </td>
                        <td
                          className={`${tableStyles.cell} ${tableStyles.right}`}
                        >
                          {row.payments}
                        </td>
                        <td
                          className={`${tableStyles.cell} ${tableStyles.right}`}
                        >
                          {formatAmounts(row.amounts)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <h3 style={{ marginTop: '1.5rem' }}>{t('dividends.byHolding')}</h3>
          {holdings.error && <p>{t('dividends.holdingsUnavailable')}</p>}
          <DividendAttribution
            transactions={dividends.data ?? []}
            tickers={[...(holdings.data?.names.keys() ?? [])]}
            onAttributed={dividends.refetch}
          />
          {!holdings.error && (
            <>
              <p style={{ opacity: 0.7 }}>{t('dividends.yieldNote')}</p>
              <p style={{ opacity: 0.7 }}>{t('dividends.totalReturnNote')}</p>
              {risk.available && <DividendRiskNote {...risk} />}
            </>
          )}
          <ExportCsvButton
            filename="dividends-by-holding"
            label={t('dividends.byHolding')}
            headers={holdingCsvHeaders(t, risk.available)}
            rows={holdingCsvRows(holdingRows, risk.available, csvFormat)}
          />
          <div className={`${tableStyles.scrollContainer} relative`}>
            <table className={tableStyles.table}>
              <thead>
                <tr>
                  <SortableHeader {...holdingHeader('ticker')}>
                    {t('dividends.holding')}
                  </SortableHeader>
                  <SortableHeader {...holdingHeader('marketValue')} right>
                    {t('dividends.marketValue')}
                  </SortableHeader>
                  <SortableHeader {...holdingHeader('payments')} right>
                    {t('dividends.payments')}
                  </SortableHeader>
                  <SortableHeader {...holdingHeader('lastPaid')}>
                    {t('dividends.lastPaid')}
                  </SortableHeader>
                  <SortableHeader {...holdingHeader('trailing12m')} right>
                    {t('dividends.trailing12m')}
                  </SortableHeader>
                  <SortableHeader {...holdingHeader('total')} right>
                    {t('dividends.allTime')}
                  </SortableHeader>
                  <SortableHeader {...holdingHeader('yield12m')} right>
                    {t('dividends.yield12m')}
                  </SortableHeader>
                  <SortableHeader {...holdingHeader('totalReturn12m')} right>
                    {t('dividends.totalReturn12m')}
                  </SortableHeader>
                  {risk.available && (
                    <>
                      <SortableHeader {...holdingHeader('volatility12m')} right>
                        {t('dividends.volatility12m')}
                      </SortableHeader>
                      <SortableHeader {...holdingHeader('sharpe12m')} right>
                        {t('dividends.sharpe12m')}
                      </SortableHeader>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {holdingRows.map((row) => (
                  <tr key={row.ticker ?? '__unattributed'}>
                    <td className={tableStyles.cell}>
                      {row.ticker ? (
                        <>
                          <ResearchLink
                            symbol={
                              isLinkableSymbol(row.ticker) ? row.ticker : null
                            }
                          >
                            {row.ticker}
                            {row.name && (
                              <span style={{ opacity: 0.7 }}>
                                {' '}
                                — {row.name}
                              </span>
                            )}
                          </ResearchLink>
                          {row.includesAttributionOnly && (
                            <span
                              data-testid="dividends-estimated-marker"
                              style={{ opacity: 0.7 }}
                            >
                              {' '}
                              {t('dividends.estimatedMarker', 'est.')}
                            </span>
                          )}
                        </>
                      ) : (
                        <span title={t('dividends.unattributedHelp')}>
                          {t('dividends.unattributed')}
                        </span>
                      )}
                    </td>
                    <td className={`${tableStyles.cell} ${tableStyles.right}`}>
                      {row.marketValueGbp === null
                        ? t('dividends.none')
                        : reporting.format(row.marketValueGbp, 'GBP')}
                    </td>
                    {row.payments === 0 ? (
                      <td className={tableStyles.cell} colSpan={4}>
                        <em>{t('dividends.noHistory')}</em>
                      </td>
                    ) : (
                      <>
                        <td
                          className={`${tableStyles.cell} ${tableStyles.right}`}
                        >
                          {row.payments}
                        </td>
                        <td className={`${tableStyles.cell} whitespace-nowrap`}>
                          {row.lastPaid ?? ''}
                        </td>
                        <td
                          className={`${tableStyles.cell} ${tableStyles.right}`}
                        >
                          {formatAmounts(row.trailing12m, row.total)}
                        </td>
                        <td
                          className={`${tableStyles.cell} ${tableStyles.right}`}
                        >
                          {formatAmounts(row.total)}
                        </td>
                      </>
                    )}
                    <td className={`${tableStyles.cell} ${tableStyles.right}`}>
                      {row.yield12m
                        ? percent(row.yield12m.pct)
                        : t('dividends.none')}
                      {row.yield12m?.estimated && (
                        <span style={{ opacity: 0.7 }}>
                          {' '}
                          {t('dividends.estimatedMarker')}
                        </span>
                      )}
                    </td>
                    <td className={`${tableStyles.cell} ${tableStyles.right}`}>
                      {row.totalReturn12m
                        ? percent(row.totalReturn12m.pct)
                        : t('dividends.none')}
                      {row.totalReturn12m?.estimated && (
                        <span style={{ opacity: 0.7 }}>
                          {' '}
                          {t('dividends.estimatedMarker')}
                        </span>
                      )}
                      {row.totalReturn12m?.partYear && (
                        <span style={{ opacity: 0.7 }}>
                          {' '}
                          {t('dividends.partYearMarker')}
                        </span>
                      )}
                    </td>
                    {risk.available && <DividendRiskCells risk={row.risk12m} />}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

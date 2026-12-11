import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { getInstrumentIndirectExposure } from '../api';
import { useConfig } from '../ConfigContext';
import { useReportingCurrency } from '../hooks/useReportingCurrency';
import { percent } from '../lib/money';
import { lookThroughSourceName } from '../lib/lookThrough';
import tableStyles from '../styles/table.module.css';
import type {
  IndirectExposureFund,
  InstrumentIndirectExposure,
} from '../types';
import { AccountLink } from './AccountLink';

const cellClass = (align: 'left' | 'right') =>
  align === 'right'
    ? `${tableStyles.cell} ${tableStyles.right}`
    : tableStyles.cell;

/** "as of <date> · <source>" for one fund's look-through data. */
function FundDataLine({ fund }: { fund: IndirectExposureFund }) {
  const { t } = useTranslation();
  const source = lookThroughSourceName(
    fund.source,
    t('lookThrough.manualSource')
  );
  return (
    <div style={{ fontSize: '0.8em', opacity: 0.75 }}>
      {t('instrumentDetail.heldThroughFunds.dataAsOf', {
        date: fund.as_of ?? '—',
        count: fund.top_holdings_count,
        pct: percent(fund.top_holdings_weight_pct, 0),
      })}{' '}
      ·{' '}
      {fund.source_url ? (
        <a href={fund.source_url} target="_blank" rel="noreferrer">
          {source}
        </a>
      ) : (
        source
      )}
    </div>
  );
}

/**
 * The owner's exposure to an instrument through funds whose published top
 * holdings include it (#11476): one row per fund and account, then the
 * direct + indirect total and the coverage caveat. Money columns are hidden
 * under relative view, as in the direct positions table.
 */
export function HeldThroughFundsTable({
  data,
}: {
  data: InstrumentIndirectExposure;
}) {
  const { t } = useTranslation();
  const { relativeViewEnabled } = useConfig();
  const reporting = useReportingCurrency();
  const showMoney = !relativeViewEnabled;
  const columns = showMoney ? 5 : 3;
  const indirectShare =
    data.total_value_gbp > 0
      ? (data.indirect_value_gbp / data.total_value_gbp) * 100
      : 0;

  return (
    <section data-testid="held-through-funds" style={{ marginBottom: '1rem' }}>
      <h3 style={{ margin: '0 0 0.5rem' }}>
        {t('instrumentDetail.heldThroughFunds.title')}
      </h3>
      {data.funds.length === 0 ? (
        <p style={{ margin: '0 0 0.5rem', opacity: 0.75 }}>
          {t('instrumentDetail.heldThroughFunds.none')}
        </p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table
            className={tableStyles.table}
            style={{ fontSize: '0.85rem' }}
            aria-label={t('instrumentDetail.heldThroughFunds.title')}
          >
            <thead>
              <tr>
                <th className={cellClass('left')}>
                  {t('instrumentDetail.heldThroughFunds.fund')}
                </th>
                <th className={cellClass('left')}>
                  {t('instrumentDetail.heldThroughFunds.account')}
                </th>
                <th className={cellClass('right')}>
                  {t('instrumentDetail.heldThroughFunds.weight')}
                </th>
                {showMoney && (
                  <th className={cellClass('right')}>
                    {t('instrumentDetail.heldThroughFunds.fundValue', {
                      symbol: reporting.symbol,
                    })}
                  </th>
                )}
                {showMoney && (
                  <th className={cellClass('right')}>
                    {t('instrumentDetail.heldThroughFunds.exposure', {
                      symbol: reporting.symbol,
                    })}
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {data.funds.map((f) => (
                <tr key={`${f.owner}-${f.account}-${f.fund_ticker}`}>
                  <td
                    className={cellClass('left')}
                    style={{ whiteSpace: 'normal' }}
                  >
                    {/* Long fund names wrap so the figures stay on a phone screen. */}
                    <div
                      style={{ minWidth: '7rem', maxWidth: 'min(18rem, 40vw)' }}
                    >
                      <Link
                        to={`/research/${encodeURIComponent(f.fund_ticker)}`}
                      >
                        {f.fund_ticker}
                      </Link>{' '}
                      <span style={{ opacity: 0.85 }}>
                        {f.fund_name !== f.fund_ticker ? f.fund_name : ''}
                      </span>
                      <FundDataLine fund={f} />
                    </div>
                  </td>
                  <td className={cellClass('left')}>
                    <Link to={`/portfolio/${encodeURIComponent(f.owner)}`}>
                      {f.owner}
                    </Link>
                    {' – '}
                    <AccountLink owner={f.owner} account={f.account}>
                      {f.account}
                    </AccountLink>
                  </td>
                  <td className={cellClass('right')}>
                    {percent(f.weight_pct, 2)}
                  </td>
                  {showMoney && (
                    <td className={cellClass('right')}>
                      {reporting.format(f.fund_value_gbp)}
                    </td>
                  )}
                  {showMoney && (
                    <td
                      className={cellClass('right')}
                      style={{ fontWeight: 600 }}
                    >
                      {reporting.format(f.exposure_gbp)}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
            {showMoney && (
              <tfoot>
                <tr data-testid="held-through-funds-indirect-total">
                  <td className={cellClass('left')} colSpan={columns - 1}>
                    {t('instrumentDetail.heldThroughFunds.indirectTotal')}
                  </td>
                  <td
                    className={cellClass('right')}
                    style={{ fontWeight: 600 }}
                  >
                    {reporting.format(data.indirect_value_gbp)}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
      <p
        data-testid="held-through-funds-total"
        style={{ margin: '0.5rem 0', fontWeight: 600 }}
      >
        {showMoney
          ? t('instrumentDetail.heldThroughFunds.combinedTotal', {
              direct: reporting.format(data.direct_value_gbp),
              indirect: reporting.format(data.indirect_value_gbp),
              total: reporting.format(data.total_value_gbp),
            })
          : t('instrumentDetail.heldThroughFunds.combinedShare', {
              pct: percent(indirectShare, 1),
            })}
      </p>
      <p
        data-testid="held-through-funds-caveat"
        style={{ margin: 0, fontSize: '0.85em', opacity: 0.75 }}
      >
        {t('instrumentDetail.heldThroughFunds.caveat')}
      </p>
    </section>
  );
}

interface LoadError {
  message: string;
  timedOut: boolean;
}

/** Loads and shows the "Held through funds" breakdown for ``ticker`` (#11476). */
export function HeldThroughFunds({ ticker }: { ticker: string }) {
  const { t } = useTranslation();
  const [data, setData] = useState<InstrumentIndirectExposure | null>(null);
  const [error, setError] = useState<LoadError | null>(null);
  // Bumped by Retry to re-run the load for the same ticker (#11485).
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError(null);
    getInstrumentIndirectExposure(ticker, controller.signal)
      .then(setData)
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError({
          message: err instanceof Error ? err.message : String(err),
          // fetchJson tags its own timeout (see api.ts sendAuthenticated).
          timedOut: Boolean((err as { timeout?: boolean } | null)?.timeout),
        });
      });
    return () => controller.abort();
  }, [ticker, attempt]);

  if (error) {
    return (
      <p role="alert" style={{ color: 'red' }}>
        {error.timedOut
          ? t('instrumentDetail.heldThroughFunds.timedOut')
          : t('instrumentDetail.heldThroughFunds.loadFailed', {
              message: error.message,
            })}{' '}
        <button
          type="button"
          onClick={() => setAttempt((n) => n + 1)}
          data-testid="held-through-funds-retry"
        >
          {t('common.retry')}
        </button>
      </p>
    );
  }
  if (!data) {
    return (
      <p role="status" style={{ opacity: 0.75 }}>
        {t('app.loading')}
      </p>
    );
  }
  return <HeldThroughFundsTable data={data} />;
}

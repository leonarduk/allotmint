import { useCallback, useContext, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getTradingPageData } from '../api';
import type { TradingAgentSettings, TradingSignal } from '../types';
import { InstrumentDetail } from '../components/InstrumentDetail';
import BackendUnavailableCard from '../components/BackendUnavailableCard';
import InfoTip from '../components/InfoTip';
import WatchlistToggle from '../components/WatchlistToggle';
import TrendWatchPanel from '../components/TrendWatchPanel';
import { RouteContext } from '../contexts/route';
import {
  ChecksSkippedBadge,
  SignalFactors,
  SignalStrength,
} from '../components/SignalDetails';
import { formatSignalAction } from '../utils/formatSignalAction';
import { describeBlockedReason } from '../utils/blockedReason';
import { createOwnerDisplayLookup } from '../utils/owners';
import { useOwners } from '../components/support/useOwners';
import useFetchWithRetry from '../hooks/useFetchWithRetry';
import TableRowsSkeleton from '../components/skeletons/TableRowsSkeleton';
import TextSkeleton from '../components/skeletons/TextSkeleton';
import LoadingStatus from '../components/skeletons/LoadingStatus';
import tableStyles from '../styles/table.module.css';
import { MAX_TRADING_SIGNAL_ROWS } from '../constants/renderLimits';
import styles from './Trading.module.css';

const SIGNAL_COLUMN_COUNT = 5;

// Threshold labels are static copy, not data -- they render immediately
// regardless of loading state (see below), so only the value column needs a
// skeleton while `getTradingPageData` is in flight.
const THRESHOLDS: {
  labelKey: string;
  label: string;
  key: keyof TradingAgentSettings;
  suffix?: 'days';
}[] = [
  { labelKey: 'trading.thresholds.rsiBuy', label: 'RSI buy below', key: 'rsi_buy' },
  { labelKey: 'trading.thresholds.rsiSell', label: 'RSI sell above', key: 'rsi_sell' },
  { labelKey: 'trading.thresholds.rsiLookback', label: 'RSI lookback', key: 'rsi_window', suffix: 'days' },
  { labelKey: 'trading.thresholds.shortMa', label: 'Short moving average', key: 'ma_short_window', suffix: 'days' },
  { labelKey: 'trading.thresholds.longMa', label: 'Long moving average', key: 'ma_long_window', suffix: 'days' },
  { labelKey: 'trading.thresholds.maxPe', label: 'Maximum P/E', key: 'pe_max' },
  { labelKey: 'trading.thresholds.maxDe', label: 'Maximum debt/equity', key: 'de_max' },
  { labelKey: 'trading.thresholds.minSharpe', label: 'Minimum Sharpe ratio', key: 'min_sharpe' },
  { labelKey: 'trading.thresholds.maxVolatility', label: 'Maximum volatility', key: 'max_volatility' },
];

type ThresholdTip = { label: string; text: string; to: string };

/** Hover text for a signal's ticker: the instrument's full name and sector. */
function instrumentTooltip(signal: Pick<TradingSignal, 'ticker' | 'name' | 'sector'>): string | undefined {
  const parts = [signal.name, signal.sector].filter(
    (part): part is string => Boolean(part && part.trim() && part !== signal.ticker)
  );
  return parts.length ? parts.join(' — ') : undefined;
}

export default function Trading() {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<TradingSignal | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  // Read directly rather than via useRoute(), which throws outside a provider.
  const selectedOwner = useContext(RouteContext)?.selectedOwner || undefined;
  const handleRetry = useCallback(() => setRetryNonce((n) => n + 1), []);
  const ownerNames = createOwnerDisplayLookup(useOwners());

  // `getTradingPageData` bundles both the strategy-threshold settings and the
  // signal list in a single slow backend call (~10s+, see #7229/#3424), so
  // the two sections below can't load independently — but the static header
  // above them can render immediately instead of waiting on it too.
  const { data, loading, error } = useFetchWithRetry(
    getTradingPageData,
    500,
    5,
    retryNonce
  );

  const loadingLabel = t('trading.loading');

  const getThresholdTip = (key: keyof TradingAgentSettings): ThresholdTip | null => {
    switch (key) {
      case 'rsi_buy':
        return {
          label: t('trading.tips.rsiInfoLabel', 'What does RSI mean?'),
          text: t(
            'trading.tips.rsiInfo',
            'RSI (Relative Strength Index) is a momentum indicator, scored 0-100, derived from recent price changes. A signal is a buy candidate when RSI is at or below this threshold.'
          ),
          to: '/metrics-explained#rsi',
        };
      case 'rsi_sell':
        return {
          label: t('trading.tips.rsiInfoLabel', 'What does RSI mean?'),
          text: t(
            'trading.tips.rsiSellInfo',
            'A signal is a sell candidate when RSI is at or above this threshold.'
          ),
          to: '/metrics-explained#rsi',
        };
      case 'rsi_window':
        return {
          label: t('trading.tips.rsiInfoLabel', 'What does RSI mean?'),
          text: t(
            'trading.tips.rsiLookbackInfo',
            'The number of days of price history used to calculate RSI.'
          ),
          to: '/metrics-explained#rsi',
        };
      case 'ma_short_window':
      case 'ma_long_window':
        return {
          label: t(
            'trading.tips.movingAverageInfoLabel',
            'What does moving average mean?'
          ),
          text: t(
            'trading.tips.movingAverageInfo',
            'A moving average is the average closing price over a fixed number of days. Signals compare the short-window average against the long-window one.'
          ),
          to: '/metrics-explained#moving-average',
        };
      case 'pe_max':
        return {
          label: t('trading.tips.peInfoLabel', 'What does P/E mean?'),
          text: t(
            'trading.tips.peInfo',
            'P/E (price/earnings) divides share price by earnings per share.'
          ),
          to: '/metrics-explained#pe-ratio',
        };
      case 'de_max':
        return {
          label: t('trading.tips.debtEquityInfoLabel', 'What does debt/equity mean?'),
          text: t(
            'trading.tips.debtEquityInfo',
            "Debt/equity divides a company's total debt by its shareholders' equity — a measure of financial leverage."
          ),
          to: '/metrics-explained#debt-equity',
        };
      case 'min_sharpe':
        return {
          label: t('trading.tips.sharpeInfoLabel', 'What does Sharpe ratio mean?'),
          text: t(
            'trading.tips.sharpeInfo',
            "The Sharpe ratio here is the portfolio's excess return over the configured risk-free rate per unit of daily volatility, annualised (× √252)."
          ),
          to: '/metrics-explained#sharpe-ratio',
        };
      case 'max_volatility':
        return {
          label: t('trading.tips.volatilityInfoLabel', 'What does volatility mean?'),
          text: t(
            'trading.tips.volatilityInfo',
            'Volatility here is the day-to-day (daily, not annualised) standard deviation of returns — how much the price has fluctuated from one day to the next.'
          ),
          to: '/metrics-explained#volatility',
        };
      default:
        return null;
    }
  };

  const signals = data?.signals ?? [];
  const blocked = data?.blocked ?? [];
  const visibleSignals = signals.slice(0, MAX_TRADING_SIGNAL_ROWS);

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>
            {t('trading.eyebrow', 'Decision support')}
          </p>
          <h2 className="text-xl md:text-2xl">{t('trading.title', 'Trading signals')}</h2>
          <p className={styles.intro}>
            {t(
              'trading.description',
              'Review signals generated from momentum, trend and optional risk filters. Signals are informational and are not trade instructions.'
            )}
          </p>
        </div>
        {loading ? (
          // `LoadingStatus` renders a <div>, which is invalid inside this
          // <span> pill badge (and would change how it sizes), so the
          // status role/live-region attributes go directly on the span
          // itself instead of nesting a LoadingStatus wrapper here.
          <span
            className={styles.signalCount}
            role="status"
            aria-live="polite"
            aria-label={loadingLabel}
          >
            <TextSkeleton width="6rem" label="" />
          </span>
        ) : error ? null : (
          <span className={styles.signalCount}>
            {t('trading.signalCount', '{{count}} active signals', {
              count: signals.length,
            })}
          </span>
        )}
      </header>

      {error ? (
        <BackendUnavailableCard onRetry={handleRetry} />
      ) : (
        <>
          <section
            className={styles.settings}
            aria-labelledby="strategy-settings-title"
          >
            <div className={styles.sectionHeading}>
              <div>
                <h2 id="strategy-settings-title">
                  {t('trading.settings.title', 'Active strategy thresholds')}
                </h2>
                <p>
                  {t(
                    'trading.settings.description',
                    'These server-managed settings determine when a signal can be generated.'
                  )}
                </p>
              </div>
              <span className={styles.readOnly}>
                {t('trading.settings.readOnly', 'Read only')}
              </span>
            </div>
            {loading && (
              // The signals table below carries the "still working" hint;
              // one per screen is enough.
              <LoadingStatus label={loadingLabel} slowAfterMs={null}>
                <span aria-hidden="true" />
              </LoadingStatus>
            )}
            <dl className={styles.thresholdGrid}>
              {THRESHOLDS.map(({ labelKey, label, key, suffix }) => {
                const tip = getThresholdTip(key);
                return (
                  <div key={key} className={styles.threshold}>
                    {/* The label is static copy, not data -- it renders
                        immediately instead of waiting behind the fetch. */}
                    <dt>
                      {t(labelKey, label)}
                      {tip && (
                        <InfoTip label={tip.label} to={tip.to}>
                          {tip.text}
                        </InfoTip>
                      )}
                    </dt>
                    <dd>
                      {loading ? (
                        <span aria-hidden="true">
                          <TextSkeleton width="3rem" label="" />
                        </span>
                      ) : data?.settings?.[key] == null ? (
                        t('trading.notEnabled', 'Not enabled')
                      ) : (
                        suffix === 'days'
                          ? t('trading.thresholdDays', '{{value}} days', {
                              value: data.settings[key],
                            })
                          : `${data.settings[key]}`
                      )}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </section>

          <section aria-labelledby="signals-title">
            <h2 id="signals-title">
              {t('trading.signalsTitle', 'Current signals')}
            </h2>
            {loading ? (
              <LoadingStatus label={loadingLabel}>
                <div className={tableStyles.scrollContainer} aria-hidden="true">
                  <table className={tableStyles.table}>
                    <caption>
                      {t('trading.signalsTableCaption', 'Trading signals')}
                    </caption>
                    <thead>
                      <tr>
                        <th className={tableStyles.cell}>
{t('trading.columns.ticker', 'Ticker')}
</th>
                        <th className={tableStyles.cell}>
{t('trading.columns.action', 'Action')}
</th>
                        <th className={tableStyles.cell}>
{t('trading.columns.strengthHeader', 'Strength')}
</th>
                        <th className={tableStyles.cell}>
{t('trading.columns.summary', 'Summary')}
</th>
                        <th className={tableStyles.cell}>
{t('trading.columns.why', 'Why')}
</th>
                      </tr>
                    </thead>
                    <tbody>
                      <TableRowsSkeleton
                        rows={5}
                        colSpan={SIGNAL_COLUMN_COUNT}
                        label=""
                        cellClassName={tableStyles.cell}
                      />
                    </tbody>
                  </table>
                </div>
              </LoadingStatus>
            ) : !signals.length ? (
              // A crossed threshold that compliance held back isn't "no
              // signal" -- the blocked list below explains it instead (#9453).
              blocked.length ? null : (
              <div className={styles.emptyState}>
                <h3>{t('trading.noSignalsTitle', 'No signals right now')}</h3>
                <p>
                  {t(
                    'trading.noSignalsDescription',
                    'No tracked instrument currently crosses the active thresholds. Signals appear when RSI or moving-average conditions are met and any enabled valuation and risk filters also pass.'
                  )}
                </p>
              </div>
              )
            ) : (
              <div className={tableStyles.scrollContainer}>
                <table className={tableStyles.table}>
                  <caption>
                    {t('trading.signalsTableCaption', 'Trading signals')}
                  </caption>
                  <thead>
                    <tr>
                      <th className={tableStyles.cell}>
{t('trading.columns.ticker', 'Ticker')}
</th>
                      <th className={tableStyles.cell}>
{t('trading.columns.action', 'Action')}
</th>
                      <th className={tableStyles.cell}>
{t('trading.columns.strengthHeader', 'Strength')}
</th>
                      <th className={tableStyles.cell}>
{t('trading.columns.summary', 'Summary')}
</th>
                      <th className={tableStyles.cell}>
{t('trading.columns.why', 'Why')}
</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleSignals.map((s, index) => (
                      <tr key={`${s.ticker}-${index}`}>
                        <td className={`${tableStyles.cell} whitespace-nowrap`}>
                          <button
                            type="button"
                            className={tableStyles.clickable}
                            onClick={() => setSelected(s)}
                            title={instrumentTooltip(s)}
                          >
                            {s.ticker}
                          </button>
                          <WatchlistToggle ticker={s.ticker} />
                        </td>
                        <td className={tableStyles.cell}>
                          {formatSignalAction(s.action)}
                          <ChecksSkippedBadge checksSkipped={s.checks_skipped} />
                        </td>
                        <td className={tableStyles.cell}>
                          <SignalStrength confidence={s.confidence} />
                        </td>
                        <td className={tableStyles.cell}>{s.reason}</td>
                        <td className={tableStyles.cell}>
                          <SignalFactors factors={s.factors} rationale={s.rationale} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {!loading && signals.length > MAX_TRADING_SIGNAL_ROWS && (
              <p>
                {t(
                  'trading.showingFirst',
                  'Showing first {{shown}} signals of {{total}}.',
                  {
                    shown: MAX_TRADING_SIGNAL_ROWS.toLocaleString(),
                    total: signals.length.toLocaleString(),
                  }
                )}
              </p>
            )}
            {!loading && blocked.length > 0 && (
              <div className={styles.emptyState}>
                <h3>
                  {t('trading.blockedTitle', 'Signals blocked by compliance')}{' '}
                  <span data-testid="blocked-count">({blocked.length})</span>
                </h3>
                <p>
                  {t(
                    'trading.blockedDescription',
                    'These instruments crossed the active thresholds, but the proposed trade would raise a new compliance warning, so no signal is shown for them.'
                  )}{' '}
                  {t(
                    'trading.blockedScope',
                    'Sell checks cover only owners who hold the instrument; buy checks cover every owner, since any of them could buy it.'
                  )}
                </p>
                <ul>
                  {blocked.map((b, i) => (
                    <li key={`${b.ticker}-${b.action}-${i}`}>
                      <strong>
                        {b.ticker} {formatSignalAction(b.action)}
                      </strong>
                      :{' '}
                      {b.reasons
                        .map((reason) =>
                          describeBlockedReason(reason, ownerNames, t)
                        )
                        .join('; ')}
                      {b.baseline_failed && (
                        <>
                          {' '}
                          <em>
                            (
                            {t(
                              'trading.blockedBaselineFailed',
                              'Compliance baseline unavailable — signals blocked until it can be checked'
                            )}
                            )
                          </em>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {selected && (
              <InstrumentDetail
                ticker={selected.ticker}
                name={selected.name ?? selected.ticker}
                currency={selected.currency ?? undefined}
                instrument_type={selected.instrument_type}
                sector={selected.sector}
                signal={selected}
                onClose={() => setSelected(null)}
              />
            )}
          </section>
        </>
      )}
      {/* Loads on its own: it does not wait for, or fail with, the signals call above. */}
      <TrendWatchPanel owner={selectedOwner} />
    </main>
  );
}

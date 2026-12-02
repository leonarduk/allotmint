import { useTranslation } from 'react-i18next';
import type { HoldingRisk } from '../lib/dividendRisk';
import { percent } from '../lib/money';
import tableStyles from '../styles/table.module.css';

const faded = { opacity: 0.7 } as const;

export function DividendRiskNote({
  riskFree,
  loading,
  error,
}: {
  /** Fraction, e.g. 0.04; null when not known. */
  riskFree: number | null;
  loading: boolean;
  error: Error | null;
}) {
  const { t } = useTranslation();
  return (
    <>
      <p style={faded}>
        {t('dividends.riskNote')}
        {riskFree != null &&
          ` ${t('dividends.riskFreeNote', { rate: percent(riskFree * 100) })}`}
      </p>
      {loading && <p style={faded}>{t('dividends.riskLoading')}</p>}
      {error && <p role="alert">{t('dividends.riskUnavailable')}</p>}
    </>
  );
}

/** The volatility and Sharpe cells of one holding row. */
export function DividendRiskCells({ risk }: { risk: HoldingRisk | null }) {
  const { t, i18n } = useTranslation();
  const className = `${tableStyles.cell} ${tableStyles.right}`;
  const marker =
    risk?.basis === 'price'
      ? t('dividends.priceOnlyMarker')
      : risk?.basis === 'partial'
        ? t('dividends.partialDividendsMarker')
        : null;
  return (
    <>
      <td className={className}>
        {risk ? percent(risk.volatilityPct) : t('dividends.none')}
        {marker && <span style={faded}> {marker}</span>}
      </td>
      <td className={className}>
        {risk?.sharpe != null
          ? new Intl.NumberFormat(i18n.language, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            }).format(risk.sharpe)
          : t('dividends.none')}
      </td>
    </>
  );
}

import { useTranslation } from 'react-i18next';
import {
  estateEstimate,
  INHERITANCE_TAX_RATE,
  INHERITANCE_TAX_RULES_YEAR,
  NIL_RATE_BAND_GBP,
  PENSIONS_IN_ESTATE_FROM_YEAR,
  RESIDENCE_NIL_RATE_BAND_GBP,
  RESIDENCE_TAPER_FROM_GBP,
} from '../utils/inheritanceTax';
import type { CashflowPerson, CashflowRow } from '../utils/pensionCashflow';

type Props = {
  rows: CashflowRow[];
  people: CashflowPerson[];
  formatMoney: (value: number) => string;
};

/**
 * The estate and estimated inheritance tax at the end of the plan, and how the
 * table's estate columns are worked out (#12097). Information only: estimates
 * from published allowances, never a statement of anyone's liability.
 */
export default function EstateNote({ rows, people, formatMoney }: Props) {
  const { t } = useTranslation();
  const last = rows[rows.length - 1];
  const estimate = last ? estateEstimate(last, people.length) : null;
  return (
    <section
      aria-labelledby="estate-estimate-heading"
      data-testid="estate-estimate"
      className="space-y-1 text-sm text-[var(--surface-card-color)]"
    >
      <h3 id="estate-estimate-heading" className="font-semibold">
        {t('pensionForecast.estate.heading')}
      </h3>
      {estimate ? (
        <p>
          {t(
            estimate.tax >= 0.5
              ? 'pensionForecast.estate.atEnd'
              : 'pensionForecast.estate.atEndNoTax',
            {
              year: estimate.year,
              estate: formatMoney(estimate.estate),
              pensions: formatMoney(estimate.pensions),
              savings: formatMoney(estimate.savings),
              tax: formatMoney(estimate.tax),
              allowance: formatMoney(estimate.allowance),
            }
          )}
        </p>
      ) : (
        <p>{t('pensionForecast.estate.unknown')}</p>
      )}
      <p className="text-xs text-[var(--surface-muted-color)]">
        {t('pensionForecast.estate.note', {
          taxYear: INHERITANCE_TAX_RULES_YEAR,
          rate: Math.round(INHERITANCE_TAX_RATE * 100),
          band: formatMoney(NIL_RATE_BAND_GBP),
          pensionsFrom: PENSIONS_IN_ESTATE_FROM_YEAR,
          residence: formatMoney(RESIDENCE_NIL_RATE_BAND_GBP),
          taper: formatMoney(RESIDENCE_TAPER_FROM_GBP),
        })}
        {people.length > 1 && <> {t('pensionForecast.estate.couple')}</>}
      </p>
    </section>
  );
}

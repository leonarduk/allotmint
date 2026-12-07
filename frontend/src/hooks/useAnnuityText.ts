import { useTranslation } from 'react-i18next';
import type { PensionAnnuity } from '../api';
import { impliedRatePct } from '../utils/pensionAnnuity';

type FormatMoney = (value: number) => string;

/** What was entered, with the implied rate as plain division. */
export function useAnnuityText() {
  const { t } = useTranslation();
  return (annuity: PensionAnnuity, formatMoney: FormatMoney) => {
    const entry = t('pensionForecast.annuity.entry', {
      price: formatMoney(annuity.price_gbp),
      amount: formatMoney(annuity.annual_income_gbp),
      age: annuity.start_age,
      increase: t(`pensionForecast.annuity.${annuity.increase}`, {
        pct: annuity.increase_pct ?? 0,
      }),
      rate: impliedRatePct(annuity).toFixed(2),
    });
    const cash = annuity.tax_free_cash_gbp;
    return cash === undefined
      ? entry
      : `${entry} ${t('pensionForecast.annuity.taxFreeAsked', {
          amount: formatMoney(cash),
        })}`;
  };
}

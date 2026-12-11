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
    const parts = [entry];
    if (cash !== undefined) {
      parts.push(
        t('pensionForecast.annuity.taxFreeAsked', { amount: formatMoney(cash) })
      );
    }
    if (annuity.joint_life_pct) {
      parts.push(
        t('pensionForecast.annuity.jointLifeEntry', {
          pct: annuity.joint_life_pct,
        })
      );
    }
    return parts.join(' ');
  };
}

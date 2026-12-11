import { useTranslation } from 'react-i18next';
import type { PensionAnnuity } from '../api';
import { useAnnuityText } from '../hooks/useAnnuityText';
import type { CashflowRow } from '../utils/pensionCashflow';
import SeverityNote from './SeverityNote';

type FormatMoney = (value: number) => string;

/** One person's annuity and what the cashflow did with it. */
export default function AnnuitySummary({
  owner,
  annuity,
  dob,
  rows,
  formatMoney,
}: {
  owner: string;
  annuity: PensionAnnuity;
  dob: string;
  rows: CashflowRow[];
  formatMoney: FormatMoney;
}) {
  const { t } = useTranslation();
  const describe = useAnnuityText();
  const row = rows.find((candidate) =>
    candidate.annuityPurchases?.some((item) => item.owner === owner)
  );
  const bought = row?.annuityPurchases?.find((item) => item.owner === owner);
  const capped = bought && annuity.price_gbp - bought.price > 0.5;
  const asked = annuity.tax_free_cash_gbp;
  const lessCash = bought && (asked ?? 0) - bought.taxFreeCash > 0.5;
  return (
    <span className="block text-xs text-[var(--surface-muted-color)]">
      <span className="block">{describe(annuity, formatMoney)}</span>
      {row && bought ? (
        <span className="block">
          {t('pensionForecast.annuity.bought', {
            year: row.year,
            age: row.year - Number(dob.slice(0, 4)),
            price: formatMoney(bought.price),
            amount: formatMoney(bought.annualAmount),
          })}{' '}
          {bought.taxFreeCash > 0.5 &&
            t('pensionForecast.annuity.taxFree', {
              amount: formatMoney(bought.taxFreeCash),
            })}
        </span>
      ) : (
        <SeverityNote level="check" inline>
          {t('pensionForecast.annuity.notBought')}
        </SeverityNote>
      )}
      {lessCash && (
        <SeverityNote level="check" inline>
          {t('pensionForecast.annuity.taxFreeCapped', {
            amount: formatMoney(bought.taxFreeCash),
          })}
        </SeverityNote>
      )}
      {capped && (
        <SeverityNote level="check" inline>
          {t('pensionForecast.annuity.capped', {
            requested: formatMoney(annuity.price_gbp),
          })}
        </SeverityNote>
      )}
    </span>
  );
}

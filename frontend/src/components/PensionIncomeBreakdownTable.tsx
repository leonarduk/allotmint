import { useTranslation } from 'react-i18next';
import type { PensionIncomeBreakdown } from '../api';

type Breakdown = PensionIncomeBreakdown & { other_income_annual?: number };

const SOURCES: Array<[keyof Breakdown, string]> = [
  ['state_pension_annual', 'state'],
  ['defined_benefit_annual', 'definedBenefit'],
  ['defined_contribution_annual', 'definedContribution'],
  // Shown only for a plan that has some (#12127).
  ['other_income_annual', 'otherIncome'],
];

// Narrow padding on phones, where the Share column gives way to a line under
// each annual figure so that nothing sits off-screen (#12018).
const PAD = 'px-1.5 py-2 sm:px-3';
const HEAD = `${PAD} font-semibold text-[var(--surface-muted-color)]`;
const CELL = `${PAD} whitespace-nowrap text-right text-[var(--surface-card-color)]`;
const WIDE_ONLY = 'hidden sm:table-cell';

const percentFormatter = new Intl.NumberFormat(undefined, {
  style: 'percent',
  minimumFractionDigits: 0,
  maximumFractionDigits: 1,
});

type Props = {
  heading: string;
  breakdown: Breakdown;
  total: number | null;
  retirementAge: number | null;
  statePensionAge: number | null;
  formatMoney: (value: number) => string;
};

/** One person's retirement income at retirement, by source. */
export default function PensionIncomeBreakdownTable({
  heading,
  breakdown,
  total,
  retirementAge,
  statePensionAge,
  formatMoney,
}: Props) {
  const { t } = useTranslation();
  // The breakdown only counts the state pension once it's being paid, so flag
  // when the chosen retirement age comes before it.
  const statePensionStartsLater =
    retirementAge != null &&
    statePensionAge != null &&
    retirementAge < statePensionAge;

  return (
    <div className="overflow-x-auto rounded-2xl bg-[var(--surface-card-bg)] p-4 shadow-sm">
      <h3 className="mb-3 text-lg font-semibold text-[var(--surface-card-color)]">
        {heading}
      </h3>
      <table
        aria-label={heading}
        className="min-w-full divide-y divide-[var(--surface-card-border)] text-sm"
      >
        <thead>
          <tr className="bg-[var(--surface-muted-bg)] text-left">
            <th className={HEAD}>{t('pensionForecast.incomeTable.source')}</th>
            {['annual', 'monthly', 'share'].map((column) => (
              <th
                key={column}
                className={`${HEAD} text-right ${column === 'share' ? WIDE_ONLY : ''}`}
              >
                {t(`pensionForecast.incomeTable.${column}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {SOURCES.filter(
            ([key]) => key !== 'other_income_annual' || breakdown[key]
          ).map(([key, source]) => {
            const annual = Number(breakdown[key] ?? 0);
            const share =
              total && total > 0
                ? percentFormatter.format(annual / total)
                : '—';
            return (
              <tr
                key={key}
                className="odd:bg-transparent even:bg-[var(--surface-muted-bg)]"
              >
                <td className={`${PAD} text-[var(--surface-muted-color)]`}>
                  {t(`pensionForecast.incomeSources.${source}`)}
                </td>
                <td className={CELL}>
                  {formatMoney(annual)}
                  <span className="block text-xs text-[var(--surface-muted-color)] sm:hidden">
                    {t('pensionForecast.incomeTable.shareOf', { share })}
                  </span>
                </td>
                <td className={CELL}>{formatMoney(annual / 12)}</td>
                <td className={`${CELL} ${WIDE_ONLY}`}>{share}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {statePensionStartsLater && (
        <p className="mt-3 text-xs text-[var(--surface-muted-color)]">
          {t('pensionForecast.ages.statePensionStartsLater', {
            retirementAge,
            spa: statePensionAge,
          })}
        </p>
      )}
    </div>
  );
}

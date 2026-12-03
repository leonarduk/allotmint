import { useTranslation } from 'react-i18next';
import type { PensionIncomeBreakdown } from '../api';

const SOURCES: Array<[keyof PensionIncomeBreakdown, string]> = [
  ['state_pension_annual', 'state'],
  ['defined_benefit_annual', 'definedBenefit'],
  ['defined_contribution_annual', 'definedContribution'],
];

const HEAD = 'px-3 py-2 font-semibold text-[var(--surface-muted-color)]';
const CELL =
  'whitespace-nowrap px-3 py-2 text-right text-[var(--surface-card-color)]';

const percentFormatter = new Intl.NumberFormat(undefined, {
  style: 'percent',
  minimumFractionDigits: 0,
  maximumFractionDigits: 1,
});

type Props = {
  heading: string;
  breakdown: PensionIncomeBreakdown;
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
              <th key={column} className={`${HEAD} text-right`}>
                {t(`pensionForecast.incomeTable.${column}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {SOURCES.map(([key, source]) => {
            const annual = Number(breakdown[key] ?? 0);
            return (
              <tr
                key={key}
                className="odd:bg-transparent even:bg-[var(--surface-muted-bg)]"
              >
                <td className="px-3 py-2 text-[var(--surface-muted-color)]">
                  {t(`pensionForecast.incomeSources.${source}`)}
                </td>
                <td className={CELL}>{formatMoney(annual)}</td>
                <td className={CELL}>{formatMoney(annual / 12)}</td>
                <td className={CELL}>
                  {total && total > 0
                    ? percentFormatter.format(annual / total)
                    : '—'}
                </td>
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

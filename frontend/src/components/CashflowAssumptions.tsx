import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { Drawdown } from '../utils/drawdown';
import { drawdownRules } from '../utils/drawdownRules';
import { monthlyExpenses, type Budget } from '../utils/expenses';
import { INHERITED_TAXED_FROM_AGE } from '../utils/pensionPots';
import {
  SACRIFICE_NI_CAP,
  SACRIFICE_NI_CAP_FROM_YEAR,
} from '../utils/takeHomePay';
import { UK_PENSION_FIGURES_TAX_YEAR } from '../utils/ukPensionFigures';

type Props = {
  inflationPct: number;
  targetAnnual: number;
  budget?: Budget;
  drawdown: Drawdown;
  /** Omitted, savings are held flat in today's money. */
  savingsGrowthPct?: number;
  formatMoney: (value: number) => string;
};

type Group = { id: string; lines: string[] };

/**
 * The yearly spending the notes quote: budget lines to the penny, as the
 * runway shows them (#12013), otherwise the retirement target.
 */
function notesAnnual(budget: Budget | undefined, targetAnnual: number) {
  const monthly = budget?.expense_items?.length
    ? monthlyExpenses(budget)
    : undefined;
  return monthly === undefined ? targetAnnual : monthly * 12;
}

function useAssumptionGroups({
  inflationPct,
  targetAnnual,
  budget,
  drawdown,
  savingsGrowthPct,
  formatMoney,
}: Props): Group[] {
  const { t } = useTranslation();
  const line = (key: string, values: Record<string, unknown> = {}) =>
    t(`pensionForecast.combine.assumptions.${key}`, values);
  const changeUnder = (sectionKey: string) =>
    line('changeUnder', { section: t(sectionKey) });
  const { taxFreeRule, orderRule } = drawdownRules(t, drawdown, formatMoney);
  const howTaken = changeUnder('pensionForecast.drawdown.heading');
  // Budget lines start and end, so no single figure is where retirement
  // spending starts (#11955).
  const spending = t(
    budget?.expense_items?.length
      ? 'pensionForecast.combine.spendingByLines'
      : 'pensionForecast.combine.spendingByTarget',
    { target: formatMoney(notesAnnual(budget, targetAnnual)) }
  );
  const savings = t(
    savingsGrowthPct === undefined
      ? 'pensionForecast.savingsGrowth.ruleFlat'
      : 'pensionForecast.savingsGrowth.ruleRate',
    { rate: savingsGrowthPct }
  );
  return [
    {
      id: 'moneyValues',
      lines: [
        line('inflation', { inflation: inflationPct }),
        line('growth'),
        line('contributions'),
        spending,
        `${savings}. ${changeUnder('pensionForecast.savingsGrowth.label')}`,
        line('lumpSums'),
        line('calendarYears'),
      ],
    },
    {
      id: 'tax',
      lines: [
        line('rates', { taxYear: UK_PENSION_FIGURES_TAX_YEAR }),
        line('salary'),
        line('pensionIncome'),
        `${taxFreeRule} ${howTaken}`,
        line('taxFreeTaken'),
        line('sacrifice', {
          year: SACRIFICE_NI_CAP_FROM_YEAR,
          cap: formatMoney(SACRIFICE_NI_CAP),
        }),
        line('reliefAtSource'),
      ],
    },
    {
      id: 'withdrawalOrder',
      lines: [`${orderRule} ${howTaken}`, line('timing')],
    },
    {
      id: 'planEnds',
      lines: [
        line('potPasses', { age: INHERITED_TAXED_FROM_AGE }),
        line('pensionsStop'),
        line('survivorSpending'),
      ],
    },
    {
      id: 'notModelled',
      lines: [
        line('noInheritanceTax'),
        line('noSurvivorPensions'),
        line('noRealPayRises'),
      ],
    },
  ];
}

/** The assumptions behind the cashflow, one line each under headings (#12130). */
export default function CashflowAssumptions(props: Props) {
  const { t } = useTranslation();
  const headingId = useId();
  const groups = useAssumptionGroups(props);
  return (
    <section
      aria-labelledby={headingId}
      className="space-y-3 text-sm text-[var(--surface-card-color)]"
    >
      <h3 id={headingId} className="text-lg font-semibold">
        {t('pensionForecast.combine.assumptions.heading')}
      </h3>
      {groups.map((group) => (
        <div key={group.id} data-testid={`assumptions-${group.id}`}>
          <h4 className="font-semibold">
            {t(`pensionForecast.combine.assumptions.${group.id}`)}
          </h4>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {group.lines.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

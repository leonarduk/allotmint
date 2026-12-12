import { useTranslation } from 'react-i18next';
import { localDateISO } from '../lib/date';
import {
  formatPlanMoney,
  formatProjectedMoney,
  savingsVerdictDetail,
} from '../lib/savingsVerdictText';
import type { AccountInput } from '../utils/accountInputs';
import { accountLabel } from '../utils/accountTypes';
import {
  THIN_MARGIN_SHARE,
  type CashflowPerson,
} from '../utils/pensionCashflow';
import type { PlanInput, PlanVerdict } from '../utils/savedPlan';
import { UK_PENSION_FIGURES_TAX_YEAR } from '../utils/ukPensionFigures';
import {
  WorkingFacts,
  WorkingSources,
  WorkingSteps,
  WorkingTable,
} from './HowWorkedOut';

/** The saved drawdown order, named as the Pension Forecast form names it. */
const ORDER_KEYS = {
  savings_first: 'savingsFirst',
  allowance_first: 'allowanceFirst',
  basic_rate_first: 'basicRateFirst',
} as const;

const money = (value: number | null | undefined, missing: string) =>
  value === null || value === undefined ? missing : formatPlanMoney(value);

/** The accounts behind the pension pot or the starting savings. */
function Accounts({
  caption,
  accounts,
}: {
  caption: string;
  accounts: AccountInput[];
}) {
  const { t } = useTranslation();
  const missing = t('howWorkedOut.noDate');
  return (
    <WorkingTable
      caption={caption}
      columns={[
        t('howWorkedOut.portfolio.account'),
        t('howWorkedOut.portfolio.updated'),
        t('howWorkedOut.verdict.oldestPrice'),
        t('howWorkedOut.portfolio.value'),
      ]}
      rows={accounts.map((account, index) => ({
        key: `${account.owner}-${account.account_type}-${index}`,
        cells: [
          [account.owner, accountLabel(account)].filter(Boolean).join(' · '),
          account.last_updated ?? missing,
          account.price_date ?? missing,
          account.unpriced_count
            ? `${formatPlanMoney(account.value_gbp)} (${t(
                'howWorkedOut.verdict.unpriced',
                { count: account.unpriced_count }
              )})`
            : formatPlanMoney(account.value_gbp),
        ],
      }))}
      footer={[
        t('howWorkedOut.total'),
        '',
        '',
        formatPlanMoney(
          accounts.reduce((sum, account) => sum + account.value_gbp, 0)
        ),
      ]}
    />
  );
}

/** One person's saved inputs and what the forecast made of them. */
function PersonInputs({ person }: { person: CashflowPerson }) {
  const { t } = useTranslation();
  const { forecast } = person;
  const notEntered = t('howWorkedOut.notEntered');
  const none = t('howWorkedOut.none');
  const field = (name: string) => t(`howWorkedOut.verdict.${name}`);
  const list = (items: string[]) => (items.length ? items.join('; ') : none);
  const planTo = Math.max(...forecast.forecast.map((row) => row.age));
  return (
    <>
      <WorkingFacts
        heading={t('howWorkedOut.verdict.personInputs', { name: person.name })}
        facts={[
          [field('dob'), forecast.dob],
          [field('retiresAt'), forecast.retirement_age],
          [field('planTo'), Number.isFinite(planTo) ? planTo : notEntered],
          [field('potNow'), formatPlanMoney(forecast.pension_pot_gbp)],
          [
            field('potAtRetirement'),
            formatPlanMoney(forecast.projected_pot_gbp),
          ],
          [field('paidIn'), money(forecast.contribution_annual, notEntered)],
          [field('ownPaidIn'), formatPlanMoney(person.contributionAnnual)],
          [field('salary'), money(person.salaryGross, notEntered)],
          [
            field('method'),
            t(`pensionForecast.cash.methods.${person.pensionMethod}`),
          ],
          [field('statePension'), money(forecast.state_pension_annual, none)],
          [
            field('statePensionFrom'),
            forecast.state_pension_date ?? t('howWorkedOut.noDate'),
          ],
          [
            field('definedBenefit'),
            list(
              (person.dbPensions ?? []).map((scheme) =>
                t('howWorkedOut.verdict.dbScheme', {
                  name: scheme.name,
                  amount: formatPlanMoney(scheme.annual_income_gbp),
                  age: scheme.normal_retirement_age,
                })
              )
            ),
          ],
          [
            field('annuity'),
            person.annuity
              ? t('howWorkedOut.verdict.annuityFrom', {
                  price: formatPlanMoney(person.annuity.price_gbp),
                  amount: formatPlanMoney(person.annuity.annual_income_gbp),
                  age: person.annuity.start_age,
                })
              : none,
          ],
          [
            t('pensionForecast.otherIncome.column'),
            list(
              (person.otherIncome ?? []).map(
                (item) =>
                  `${item.label}: ${formatPlanMoney(item.amount)} (${t(
                    `pensionForecast.otherIncome.types.${item.type}`
                  )}, ${item.start_year ?? '—'}–${item.end_year ?? '—'})`
              )
            ),
          ],
          [
            field('lumpSums'),
            list(
              (person.lumpSums ?? []).map(
                (lump) =>
                  `${lump.year} ${lump.label}: ${formatPlanMoney(lump.amount)}`
              )
            ),
          ],
        ]}
      />
      {forecast.pension_pot_accounts && (
        <Accounts
          caption={t('howWorkedOut.verdict.potAccounts', { name: person.name })}
          accounts={forecast.pension_pot_accounts}
        />
      )}
    </>
  );
}

/** Household inputs: starting savings, spending, growth and drawdown. */
function HouseholdInputs({ plan }: { plan: PlanInput }) {
  const { t } = useTranslation();
  const field = (name: string) => t(`howWorkedOut.verdict.${name}`);
  const { drawdown, budget } = plan;
  const forecast = plan.people[0]?.forecast;
  const items = budget?.expense_items ?? [];
  return (
    <>
      <WorkingFacts
        heading={t('howWorkedOut.verdict.household')}
        facts={[
          [
            field('savingsToday'),
            'total' in plan.isas
              ? formatPlanMoney(plan.isas.total)
              : t('howWorkedOut.unknown'),
          ],
          [
            field('retirementSpending'),
            items.length
              ? t('howWorkedOut.verdict.spendingFromLines')
              : formatPlanMoney(plan.targetAnnual),
          ],
          [
            field('currentSpending'),
            items.length
              ? t('howWorkedOut.verdict.spendingFromLines')
              : money(
                  budget?.current_expenses_monthly === undefined
                    ? undefined
                    : budget.current_expenses_monthly * 12,
                  t('howWorkedOut.notEntered')
                ),
          ],
          [
            field('growth'),
            forecast?.investment_growth_pct === undefined
              ? t('howWorkedOut.unknown')
              : `${forecast.investment_growth_pct}%`,
          ],
          [
            field('savingsGrowth'),
            plan.savingsGrowthPct === undefined
              ? field('savingsGrowthFlat')
              : `${plan.savingsGrowthPct}%`,
          ],
          [
            field('order'),
            t(`pensionForecast.drawdown.${ORDER_KEYS[drawdown.order]}`),
          ],
          [
            t('pensionForecast.drawdown.taxFreeCash'),
            t(
              drawdown.taxFreeCash === 'staged'
                ? 'pensionForecast.drawdown.staged'
                : 'pensionForecast.drawdown.withWithdrawals'
            ),
          ],
          [
            field('personalAllowance'),
            formatPlanMoney(drawdown.personalAllowance),
          ],
          [field('basicRateLimit'), formatPlanMoney(drawdown.basicRateLimit)],
        ]}
      />
      {items.length > 0 && (
        <WorkingTable
          caption={t('howWorkedOut.verdict.budgetLines')}
          columns={[
            t('howWorkedOut.verdict.budgetItem'),
            t('howWorkedOut.verdict.monthly'),
            t('howWorkedOut.verdict.yearly'),
          ]}
          rows={items.map((item, index) => ({
            key: `${item.label}-${index}`,
            cells: [
              item.label,
              item.frequency === 'monthly' ? formatPlanMoney(item.amount) : '',
              item.frequency === 'yearly' ? formatPlanMoney(item.amount) : '',
            ],
          }))}
        />
      )}
    </>
  );
}

/** The year-by-year rows the verdict reads. */
function YearByYear({ verdict }: { verdict: PlanVerdict }) {
  const { t } = useTranslation();
  const unknown = t('howWorkedOut.unknown');
  const { rows, without } = verdict;
  const column = (name: string) => t(`howWorkedOut.verdict.${name}`);
  // Growth is part of the year-end balance, so it is listed when there is any.
  const grows = rows.some((row) => row.savingsGrowth);
  return (
    <WorkingTable
      caption={t('howWorkedOut.verdict.yearByYear')}
      columns={[
        column('year'),
        column('income'),
        column('lumpSumColumn'),
        column('spending'),
        column('leftOver'),
        ...(grows ? [column('growthColumn')] : []),
        column('savingsEnd'),
        ...(without ? [column('savingsWithoutLumpSums')] : []),
      ]}
      rows={rows.map((row, index) => ({
        key: String(row.year),
        cells: [
          row.year,
          formatPlanMoney(row.total),
          formatPlanMoney(row.lumpSum),
          money(row.spending, unknown),
          money(row.net, unknown),
          ...(grows ? [formatPlanMoney(row.savingsGrowth ?? 0)] : []),
          money(row.balance, unknown),
          ...(without ? [money(without[index]?.balance, unknown)] : []),
        ],
      }))}
    />
  );
}

/**
 * The working behind the plan status verdict (#12098): the plan the card ran
 * and the very rows it read the verdict from.
 */
export default function PlanVerdictWorking({
  plan,
  verdict,
  today,
}: {
  plan: PlanInput;
  verdict: PlanVerdict;
  /** The day the rows were worked out; the first year counts from it. */
  today: Date;
}) {
  const { t } = useTranslation();
  const inflation = plan.people[0]?.forecast.inflation_pct;
  const steps = [
    'total' in plan.isas
      ? t('howWorkedOut.verdict.stepStart', {
          amount: formatPlanMoney(plan.isas.total),
        })
      : t('howWorkedOut.verdict.stepStartMissing'),
    t('howWorkedOut.verdict.stepYear'),
    ...(plan.savingsGrowthPct === undefined
      ? []
      : [t('howWorkedOut.verdict.stepGrowth', { pct: plan.savingsGrowthPct })]),
    t('howWorkedOut.verdict.stepPartYear', {
      year: today.getFullYear(),
      date: localDateISO(today),
    }),
    t('howWorkedOut.verdict.stepRunOut'),
    t('howWorkedOut.verdict.stepThin', { pct: THIN_MARGIN_SHARE * 100 }),
    ...(verdict.without ? [t('howWorkedOut.verdict.stepLumpSums')] : []),
    ...(inflation
      ? [t('howWorkedOut.verdict.stepTodaysMoney', { pct: inflation })]
      : []),
  ];
  const detail = savingsVerdictDetail(t, verdict.rows, formatProjectedMoney);
  return (
    <>
      {detail.length > 0 && (
        <p data-testid="verdict-detail">{detail.join(' ')}</p>
      )}
      <WorkingSteps steps={steps} />
      <HouseholdInputs plan={plan} />
      {plan.people.map((person) => (
        <PersonInputs key={person.owner} person={person} />
      ))}
      {'total' in plan.isas && plan.isas.accounts && (
        <Accounts
          caption={t('howWorkedOut.verdict.savingsAccounts')}
          accounts={plan.isas.accounts}
        />
      )}
      <YearByYear verdict={verdict} />
      <WorkingSources
        rulesYear={UK_PENSION_FIGURES_TAX_YEAR}
        links={[
          {
            to: '/pension/forecast',
            label: t('howWorkedOut.verdict.editForecast'),
          },
          ...plan.people.map((person) => ({
            to: `/accounts?${new URLSearchParams({ owner: person.owner })}`,
            label: t('howWorkedOut.editAccounts', { name: person.name }),
          })),
        ]}
      />
    </>
  );
}

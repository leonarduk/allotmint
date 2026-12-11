import type { TFunction } from 'i18next';
import type { PensionDrawdownSettings, PensionForecastSettings } from '../api';
import { resolveDrawdown } from './drawdown';
import { monthlyExpenses, type Budget } from './expenses';
import { monthlyContributions } from './pensionContributions';

type Money = (value: number) => string;

const join = (parts: Array<string | false | undefined>) =>
  parts.filter(Boolean).join(' · ');

/** The age a person retires at and what goes into their pension each month. */
export function personSectionSummary(
  t: TFunction,
  money: Money,
  settings: PensionForecastSettings,
  retirementAge: number | string | undefined,
  monthlySpending?: number
): string {
  const { own, employer, needsSalary } = monthlyContributions(settings);
  return join([
    Boolean(retirementAge) &&
      t('pensionForecast.sections.retiresAt', { age: retirementAge }),
    needsSalary
      ? t('pensionForecast.sections.salaryNeeded')
      : t('pensionForecast.sections.intoPension', {
          amount: money(own + employer),
        }),
    monthlySpending !== undefined &&
      t('pensionForecast.sections.spending', {
        amount: money(monthlySpending),
      }),
  ]);
}

/** Salary, defined benefit schemes, annuity and expected lump sums. */
export function pensionsSectionSummary(
  t: TFunction,
  money: Money,
  settings: PensionForecastSettings
): string {
  const salary = settings.current_salary_annual;
  const schemes = settings.db_pensions?.length;
  const lumps = settings.lump_sums?.length;
  return join([
    salary !== undefined
      ? t('pensionForecast.sections.salary', { amount: money(salary) })
      : monthlyContributions(settings).needsSalary
        ? t('pensionForecast.sections.salaryNeeded')
        : t('pensionForecast.sections.noSalary'),
    Boolean(schemes) &&
      t('pensionForecast.sections.dbPensions', { total: schemes }),
    Boolean(settings.annuity) && t('pensionForecast.sections.annuity'),
    Boolean(lumps) && t('pensionForecast.sections.lumpSums', { total: lumps }),
  ]);
}

export function drawdownSectionSummary(
  t: TFunction,
  saved: PensionDrawdownSettings | undefined
): string {
  const { taxFreeCash, order } = resolveDrawdown(saved);
  const orderKey = {
    savings_first: 'savingsFirst',
    allowance_first: 'allowanceFirst',
    basic_rate_first: 'basicRateFirst',
  }[order];
  return join([
    t(
      `pensionForecast.drawdown.${taxFreeCash === 'staged' ? 'staged' : 'withWithdrawals'}`
    ),
    t(`pensionForecast.drawdown.${orderKey}`),
  ]);
}

export function budgetSectionSummary(
  t: TFunction,
  money: Money,
  budget: Budget
): string {
  const monthly = monthlyExpenses(budget);
  const lines = budget.expense_items?.length;
  return join([
    monthly === undefined
      ? t('pensionForecast.sections.noBudget')
      : t('pensionForecast.sections.spendingNow', { amount: money(monthly) }),
    Boolean(lines) &&
      t('pensionForecast.sections.budgetLines', { total: lines }),
  ]);
}

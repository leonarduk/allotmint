import type { PensionForecastSettings } from '../api';
import {
  DEFAULT_EMPLOYER_CONTRIBUTION,
  DEFAULT_EMPLOYER_PERCENT,
  DEFAULT_MONTHLY_SAVINGS,
  DEFAULT_SAVINGS_PERCENT,
} from './pensionDefaults';
import { PENSION_MONTHLY_ALLOWANCE_GBP } from './ukPensionFigures';

export type MonthlyContributions = {
  own: number;
  employer: number;
  /** A percentage is chosen but there is no salary to take it from. */
  needsSalary: boolean;
  /** A percentage came to more than the annual allowance leaves. */
  capped: boolean;
};

const pennies = (value: number) => Math.round(value * 100) / 100;

/**
 * What each side pays in a month, from amounts or percentages of gross salary.
 * Both share the annual allowance, the person's own contribution first.
 */
export function monthlyContributions(
  settings: PensionForecastSettings
): MonthlyContributions {
  const salary = settings.current_salary_annual;
  const ofSalary = (percent: number) =>
    pennies(((salary ?? 0) * percent) / 100 / 12);
  const ownPercent = settings.savings_basis === 'percent';
  const employerPercent = settings.employer_basis === 'percent';
  const wantedOwn = ownPercent
    ? ofSalary(settings.savings_percent ?? DEFAULT_SAVINGS_PERCENT)
    : (settings.monthly_savings ?? DEFAULT_MONTHLY_SAVINGS);
  const wantedEmployer = employerPercent
    ? ofSalary(settings.employer_percent ?? DEFAULT_EMPLOYER_PERCENT)
    : (settings.employer_contribution_monthly ?? DEFAULT_EMPLOYER_CONTRIBUTION);
  const own = Math.min(wantedOwn, PENSION_MONTHLY_ALLOWANCE_GBP);
  const employer = Math.min(
    wantedEmployer,
    PENSION_MONTHLY_ALLOWANCE_GBP - own
  );
  return {
    own,
    employer,
    needsSalary: salary === undefined && (ownPercent || employerPercent),
    capped:
      (ownPercent && own < wantedOwn) ||
      (employerPercent && employer < wantedEmployer),
  };
}

import type { PensionForecastSettings } from '../api';
import {
  DEFAULT_EMPLOYER_CONTRIBUTION,
  DEFAULT_EMPLOYER_PERCENT,
  DEFAULT_MONTHLY_SAVINGS,
  DEFAULT_PENSION_METHOD,
  DEFAULT_SAVINGS_PERCENT,
} from './pensionDefaults';
import {
  PENSION_ANNUAL_ALLOWANCE_GBP,
  PENSION_MONTHLY_ALLOWANCE_GBP,
  TAPER_ADJUSTED_INCOME_GBP,
  TAPER_MINIMUM_ALLOWANCE_GBP,
  TAPER_THRESHOLD_INCOME_GBP,
} from './ukPensionFigures';

export type MonthlyContributions = {
  own: number;
  employer: number;
  /** A percentage is chosen but there is no salary to take it from. */
  needsSalary: boolean;
  /** A percentage came to more than the annual allowance leaves. */
  capped: boolean;
};

const pennies = (value: number) => Math.round(value * 100) / 100;

/** What each side asks to pay in a month, before the allowance limits it. */
function plannedContributions(settings: PensionForecastSettings) {
  const salary = settings.current_salary_annual;
  const ofSalary = (percent: number) => ((salary ?? 0) * percent) / 100 / 12;
  const ownPercent = settings.savings_basis === 'percent';
  const employerPercent = settings.employer_basis === 'percent';
  const wantedOwn = ownPercent
    ? ofSalary(settings.savings_percent ?? DEFAULT_SAVINGS_PERCENT)
    : (settings.monthly_savings ?? DEFAULT_MONTHLY_SAVINGS);
  const wantedEmployer = employerPercent
    ? ofSalary(settings.employer_percent ?? DEFAULT_EMPLOYER_PERCENT)
    : (settings.employer_contribution_monthly ?? DEFAULT_EMPLOYER_CONTRIBUTION);
  return {
    own: wantedOwn,
    employer: wantedEmployer,
    ownPercent,
    employerPercent,
  };
}

/**
 * What each side pays in a month, from amounts or percentages of gross salary.
 * Both share the annual allowance, the person's own contribution first.
 */
export function monthlyContributions(
  settings: PensionForecastSettings
): MonthlyContributions {
  const planned = plannedContributions(settings);
  const { ownPercent, employerPercent } = planned;
  // An amount is used as entered; a percentage is rounded to pennies.
  const wantedOwn = ownPercent ? pennies(planned.own) : planned.own;
  const wantedEmployer = employerPercent
    ? pennies(planned.employer)
    : planned.employer;
  const own = Math.min(wantedOwn, PENSION_MONTHLY_ALLOWANCE_GBP);
  const employer = Math.min(
    wantedEmployer,
    PENSION_MONTHLY_ALLOWANCE_GBP - own
  );
  return {
    own,
    employer,
    needsSalary:
      settings.current_salary_annual === undefined &&
      (ownPercent || employerPercent),
    capped:
      (ownPercent && own < wantedOwn) ||
      (employerPercent && employer < wantedEmployer),
  };
}

export type TaperedAllowance = {
  thresholdIncome: number;
  adjustedIncome: number;
  /** The reduced annual allowance. */
  allowance: number;
  /**
   * Requested own and employer contributions for a year, before the page's
   * monthly allowance cap; the forecast projects `monthlyContributions`.
   */
  contributions: number;
  /** How far the contributions are over the reduced allowance; 0 if within. */
  excess: number;
};

/**
 * The tapered annual allowance, or null when salary and pension contributions
 * do not reduce it (or there is no salary to judge by). Salary is taken as the
 * only taxable income, before any salary sacrifice, with sacrifice
 * arrangements made after 8 July 2015. Carry-forward, other income and the
 * money purchase annual allowance are not known to the page.
 *
 * Threshold income is net income, less relief at source contributions, plus
 * salary sacrificed. Adjusted income is net income, plus net pay and employer
 * contributions. Net pay and salary sacrifice have already reduced net income,
 * so on salary alone the results are:
 *   threshold = salary, less own contributions unless sacrificed
 *   adjusted  = salary plus the employer's own contributions
 *
 * Contributions count as planned, except that own contributions take no more
 * than the standard allowance off threshold income: the page never pays in
 * more, and a larger figure would hide a taper.
 */
export function taperedAllowance(
  settings: PensionForecastSettings
): TaperedAllowance | null {
  const salary = settings.current_salary_annual;
  if (salary === undefined) return null;
  const planned = plannedContributions(settings);
  const own = pennies(planned.own * 12);
  const employer = pennies(planned.employer * 12);
  const sacrificed =
    (settings.pension_method ?? DEFAULT_PENSION_METHOD) === 'salary_sacrifice';
  const deducted = Math.min(own, PENSION_ANNUAL_ALLOWANCE_GBP);
  const thresholdIncome = sacrificed ? salary : Math.max(0, salary - deducted);
  const adjustedIncome = salary + employer;
  if (
    thresholdIncome <= TAPER_THRESHOLD_INCOME_GBP ||
    adjustedIncome <= TAPER_ADJUSTED_INCOME_GBP
  )
    return null;
  const reduction = Math.floor(
    (adjustedIncome - TAPER_ADJUSTED_INCOME_GBP) / 2
  );
  const allowance = Math.max(
    TAPER_MINIMUM_ALLOWANCE_GBP,
    PENSION_ANNUAL_ALLOWANCE_GBP - reduction
  );
  const contributions = pennies(own + employer);
  return {
    thresholdIncome,
    adjustedIncome,
    allowance,
    contributions,
    excess: Math.max(0, pennies(contributions - allowance)),
  };
}

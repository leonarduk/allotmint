import type { PensionForecastSettings } from '../api';
import {
  householdBudget,
  monthlyExpenses,
  retirementMonthlySpending,
} from './expenses';
import { monthlyContributions } from './pensionContributions';
import {
  DEFAULT_DEATH_AGE,
  DEFAULT_PENSION_METHOD,
} from './pensionDefaults';
import { FULL_NEW_STATE_PENSION_ANNUAL_GBP } from './ukPensionFigures';

export type ForecastPerson = {
  owner: string;
  settings: PensionForecastSettings;
};

/** One person's inputs, with defaults filled in as the forecast would. */
function personInputs({ owner, settings }: ForecastPerson) {
  const paid = monthlyContributions(settings);
  return [
    owner,
    settings.death_age ?? DEFAULT_DEATH_AGE,
    settings.retirement_age ?? null,
    settings.state_pension_annual ?? FULL_NEW_STATE_PENSION_ANNUAL_GBP,
    paid.own,
    paid.employer,
    settings.current_salary_annual ?? null,
    settings.pension_method ?? DEFAULT_PENSION_METHOD,
    settings.db_pensions ?? [],
    settings.lump_sums ?? null,
    settings.annuity ?? null,
    settings.other_income ?? null,
  ];
}

/**
 * Everything a forecast and its cashflow are worked out from. Results made with
 * a different key are out of date; saving a value equal to its default is not a
 * change.
 */
export function forecastInputsKey(
  own: ForecastPerson,
  partner?: ForecastPerson
): string {
  const { settings } = own;
  const budget = householdBudget(settings, partner?.settings);
  return JSON.stringify([
    personInputs(own),
    partner ? personInputs(partner) : null,
    retirementMonthlySpending(budget, settings.monthly_spending),
    settings.career_path ?? 'balanced',
    monthlyExpenses(budget) ?? null,
  ]);
}

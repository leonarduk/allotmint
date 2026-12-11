import type { PensionForecastSettings } from '../api';
import {
  householdBudget,
  monthlyExpenses,
  retirementMonthlySpending,
} from './expenses';
import { monthlyContributions } from './pensionContributions';
import { DEFAULT_DEATH_AGE, DEFAULT_PENSION_METHOD } from './pensionDefaults';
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

/** JSON with object keys in a fixed order, so equal inputs give equal text. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b))
        )
      : item
  );

/**
 * FNV-1a: enough to tell saved inputs apart, without keeping a copy. A 32-bit
 * collision is unlikely, and would show an older verdict with its time only
 * until the fresh one arrives.
 */
function hash(text: string): string {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    value = Math.imul(value ^ text.charCodeAt(index), 0x01000193);
  }
  return (value >>> 0).toString(36);
}

/** Identifies the saved inputs of the owner and, when planning together, partner. */
export function planInputsHash(
  settings: PensionForecastSettings,
  partner?: { owner: string; settings: PensionForecastSettings }
): string {
  return hash(canonical([settings, partner?.owner, partner?.settings]));
}

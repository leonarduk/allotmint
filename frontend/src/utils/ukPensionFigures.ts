// UK pension reference figures used to seed and bound the Pension Forecast
// form. The tax and State Pension figures come from the rules table; change
// them in backend/common/tax_rules.py.

import { TAX_RULES, TAX_RULES_TAX_YEAR } from "./taxRules.generated";

export const UK_PENSION_FIGURES_TAX_YEAR = TAX_RULES_TAX_YEAR;

/**
 * Pension annual allowance: the most that can be paid into pensions in a tax
 * year with tax relief -- your contributions (including tax relief) and your
 * employer's combined. It is lower for very high earners (the taper below),
 * and the money purchase annual allowance below applies once a pension has
 * been flexibly accessed. The form only mentions that; the cashflow applies it
 * to contributions from earnings after retirement (#12127).
 */
export const PENSION_ANNUAL_ALLOWANCE_GBP =
  TAX_RULES.pensionAnnualAllowanceGbp.value;
export const MONEY_PURCHASE_ANNUAL_ALLOWANCE_GBP =
  TAX_RULES.moneyPurchaseAnnualAllowanceGbp.value;
export const PENSION_MONTHLY_ALLOWANCE_GBP = PENSION_ANNUAL_ALLOWANCE_GBP / 12;

/**
 * Tapered annual allowance, unchanged since April 2023. It applies only when
 * threshold income AND adjusted income are both over their limits, and then
 * takes £1 off for every £2 of adjusted income over its limit.
 */
export const TAPER_THRESHOLD_INCOME_GBP =
  TAX_RULES.taperThresholdIncomeGbp.value;
export const TAPER_ADJUSTED_INCOME_GBP = TAX_RULES.taperAdjustedIncomeGbp.value;
export const TAPER_MINIMUM_ALLOWANCE_GBP =
  TAX_RULES.taperMinimumAllowanceGbp.value;

/** Full new State Pension (35 qualifying NI years). */
export const FULL_NEW_STATE_PENSION_WEEKLY_GBP =
  TAX_RULES.fullNewStatePensionWeeklyGbp.value;
export const FULL_NEW_STATE_PENSION_ANNUAL_GBP =
  TAX_RULES.fullNewStatePensionAnnualGbp.value;

export type Household = "single" | "couple";
export type LivingStandard = "minimum" | "moderate" | "comfortable";

/**
 * Pensions UK Retirement Living Standards, 2026/27 (as published by Which?):
 * annual spending after tax, assuming the home is owned outright (no rent or
 * mortgage).
 */
export const RETIREMENT_LIVING_STANDARDS_ANNUAL_GBP: Record<
  Household,
  Record<LivingStandard, number>
> = {
  single: { minimum: 13_900, moderate: 32_700, comfortable: 45_400 },
  couple: { minimum: 22_500, moderate: 45_400, comfortable: 62_700 },
};

export const LIVING_STANDARDS: LivingStandard[] = [
  "minimum",
  "moderate",
  "comfortable",
];

/** Monthly equivalent, rounded to the nearest £10 so it lands on the slider's step. */
export const livingStandardMonthly = (
  household: Household,
  standard: LivingStandard,
) =>
  Math.round(RETIREMENT_LIVING_STANDARDS_ANNUAL_GBP[household][standard] / 120) *
  10;

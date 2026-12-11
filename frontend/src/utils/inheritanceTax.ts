import type { CashflowRow } from './pensionCashflow';
import { TAX_RULES, TAX_RULES_TAX_YEAR } from './taxRules.generated';

/**
 * An estimated estate and inheritance tax at each year end (#12097): what
 * would be left if the last person in the plan died then. Information only:
 * arithmetic on published allowances, not anyone's actual liability.
 *
 * The estate is the savings balance plus, from April 2027 when unused pension
 * funds come into the estate, the pension pots. The home and anything else
 * the plan does not hold are not in it, so the residence nil-rate band (which
 * needs a home left to direct descendants) is not applied. A couple is taken
 * as married or civil partners: the first to die leaves everything to the
 * other, free of inheritance tax, and their unused nil-rate band passes on.
 */

/** Each person's nil-rate band, in today's money. */
export const NIL_RATE_BAND_GBP = TAX_RULES.ihtNilRateBandGbp.value;
export const INHERITANCE_TAX_RATE = TAX_RULES.ihtRate.value;
/** Year ends from this year on count the pension pots. */
export const PENSIONS_IN_ESTATE_FROM_YEAR =
  TAX_RULES.ihtPensionsInEstateFromYear.value;
export const RESIDENCE_NIL_RATE_BAND_GBP =
  TAX_RULES.ihtResidenceNilRateBandGbp.value;
export const RESIDENCE_TAPER_FROM_GBP =
  TAX_RULES.ihtResidenceTaperFromGbp.value;
/** The tax year the allowances were set for. */
export const INHERITANCE_TAX_RULES_YEAR = TAX_RULES_TAX_YEAR;

export type EstateEstimate = {
  year: number;
  /** Pension pots counted in the estate: none before April 2027. */
  pensions: number;
  /** The savings balance at the year end, never below zero. */
  savings: number;
  estate: number;
  /** The nil-rate bands set against it: one for each person in the plan. */
  allowance: number;
  /** Estimated inheritance tax on the estate above the allowance. */
  tax: number;
};

/**
 * The estate and estimated inheritance tax at one year end. Null when the
 * savings balance is unknown, so no estate can be stated.
 */
export function estateEstimate(
  row: Pick<CashflowRow, 'year' | 'balance' | 'pensionPot'>,
  peopleCount: number
): EstateEstimate | null {
  if (row.balance === null) return null;
  const pensions =
    row.year >= PENSIONS_IN_ESTATE_FROM_YEAR ? Math.max(row.pensionPot, 0) : 0;
  const savings = Math.max(row.balance, 0);
  const estate = pensions + savings;
  const allowance = NIL_RATE_BAND_GBP * Math.max(peopleCount, 1);
  return {
    year: row.year,
    pensions,
    savings,
    estate,
    allowance,
    tax: Math.max(estate - allowance, 0) * INHERITANCE_TAX_RATE,
  };
}

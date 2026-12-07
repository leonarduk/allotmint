import type { PensionAnnuity } from '../api';
import { TAX_FREE_SHARE, type Pot } from './pensionPots';

/** One annuity bought in the cashflow. */
export type AnnuityPurchase = {
  owner: string;
  /** What left the pot, which is less than asked for if the pot fell short. */
  price: number;
  /** A year's payment for that price, before any yearly increase. */
  annualAmount: number;
  /** Tax-free cash paid out of the pot alongside the purchase. */
  taxFreeCash: number;
};

/** The yearly amount as a share of the price: plain arithmetic, not a quote. */
export const impliedRatePct = (annuity: PensionAnnuity): number =>
  (annuity.annual_income_gbp / annuity.price_gbp) * 100;

/**
 * What a year's payment is worth `years` after purchase, as a multiple of the
 * first one, in the forecast's price basis. Level and fixed increases lose
 * value to inflation; an inflation-linked one stays flat. With inflation of
 * zero (a nominal forecast) this is just the increase itself.
 */
export function annuityFactor(
  annuity: PensionAnnuity,
  inflationPct: number,
  years: number
): number {
  if (annuity.increase === 'inflation') return 1;
  const rise = annuity.increase === 'fixed' ? (annuity.increase_pct ?? 0) : 0;
  return ((1 + rise / 100) / (1 + inflationPct / 100)) ** years;
}

/**
 * Take the tax-free cash that goes with a purchase and say how much it was.
 * Staged cash comes out of the instalments still to come, and only when an
 * amount is asked for. Otherwise it is the asked-for amount, or by default the
 * price's own 25% (a third of the price), within 25% of the pot and the lump
 * sum allowance.
 */
function takeCash(pot: Pot, annuity: PensionAnnuity): number {
  const asked = annuity.tax_free_cash_gbp;
  const balance = Math.max(pot.balance, 0);
  const allowanceLeft = Math.max(0, pot.lumpSumAllowance - pot.taxFreeUsed);
  let cash: number;
  if (pot.stagedYears !== null) {
    const toCome = (pot.instalment ?? 0) * pot.instalmentsLeft;
    cash = Math.min(asked ?? 0, toCome, balance);
    if (cash > 0) pot.instalment! -= cash / pot.instalmentsLeft;
  } else {
    const limit = Math.min(balance * TAX_FREE_SHARE, allowanceLeft);
    const withPrice =
      (annuity.price_gbp * TAX_FREE_SHARE) / (1 - TAX_FREE_SHARE);
    cash = Math.min(asked ?? withPrice, limit);
  }
  pot.balance = balance - cash;
  pot.taxFreeUsed += cash;
  return cash;
}

/**
 * Buy an annuity from `pot`: tax-free cash first, then the price from what is
 * left, keeping back any staged cash still to come. A price the pot cannot
 * cover is cut to what it can, with the yearly amount cut in proportion.
 * Cash beyond what the price brings leaves three times that excess in the pot
 * as wholly taxable. Returns null when there is nothing to buy with and no
 * cash to take.
 */
export function buyAnnuity(
  pot: Pot,
  annuity: PensionAnnuity
): AnnuityPurchase | null {
  const before = Math.max(pot.balance, 0);
  const taxFreeCash = takeCash(pot, annuity);
  const reserved = (pot.instalment ?? 0) * pot.instalmentsLeft;
  const price = Math.max(
    0,
    Math.min(annuity.price_gbp, pot.balance - reserved)
  );
  if (price <= 0.005 && taxFreeCash <= 0.005) return null;
  pot.balance -= price;
  const excess = taxFreeCash / TAX_FREE_SHARE - taxFreeCash - price;
  if (pot.stagedYears === null && excess > 0.005) {
    pot.crystallised = Math.min(excess, pot.balance);
  }
  // The illustrative draw used without a spending figure shrinks with the pot.
  if (before > 0) pot.annualDraw *= pot.balance / before;
  return {
    owner: pot.owner,
    price,
    annualAmount: annuity.annual_income_gbp * (price / annuity.price_gbp),
    taxFreeCash,
  };
}

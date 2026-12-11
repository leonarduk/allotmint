import type { PensionIncomeBreakdown } from '../api';
import type { CashflowPerson, CashflowStatus } from './pensionCashflow';
import { pensionIncomeTax } from './takeHomePay';
import {
  DEFAULT_DRAWDOWN,
  LUMP_SUM_ALLOWANCE_GBP,
  type Drawdown,
} from './drawdown';
import { TAX_RULES } from './taxRules.generated';

/** Share of each draw from a person's own pot that is free of income tax. */
export const TAX_FREE_SHARE = TAX_RULES.taxFreeShare.value;
/** The most a person can usually take tax-free in total. */
export const LUMP_SUM_ALLOWANCE = LUMP_SUM_ALLOWANCE_GBP;
/** From this age at death, whoever inherits a pot pays income tax on it. */
const INHERITED_TAXED_FROM_AGE = TAX_RULES.inheritedTaxedFromAge.value;

export type Pot = {
  /** Whose pension it is. */
  owner: string;
  /** Who draws it now. */
  holder: string;
  balance: number;
  /** Paid at the start of each year while the balance lasts. */
  annualDraw: number;
  /** What a pound left in the pot is worth a year later. */
  growth: number;
  /** The owner's age when it passed on; null while they still hold it. */
  passedAtAge: number | null;
  taxFreeUsed: number;
  empty: boolean;
  /** The most tax-free cash this person can take in total. */
  lumpSumAllowance: number;
  /** Years to take the tax-free cash over; null takes 25% of each draw instead. */
  stagedYears: number | null;
  /** Each year's tax-free instalment; null until the first year it can be taken. */
  instalment: number | null;
  /** Instalment years still to come. */
  instalmentsLeft: number;
  /**
   * Part of the balance whose tax-free cash has already been taken, so draws
   * from it are wholly taxable. It is drawn first.
   */
  crystallised?: number;
};

/** Tax-free cash in a draw of `paid`, given `alreadyTaken` of the allowance. */
export function taxFreePart(
  paid: number,
  alreadyTaken = 0,
  allowance = LUMP_SUM_ALLOWANCE
): number {
  return Math.min(paid * TAX_FREE_SHARE, Math.max(0, allowance - alreadyTaken));
}

/**
 * A year of retirement income after tax, from the forecast's breakdown.
 *
 * `projectedPotGbp` caps the draw at the pot's value, as `drawPots` does in
 * the first retirement year, so the headline and the cashflow table agree on
 * the same inputs. `taxFreeAlreadyTaken` is the lump sum allowance already
 * used by earlier draws; the page has no record of cash taken before the
 * forecast, and says so.
 */
export function netRetirementIncome(
  breakdown: PensionIncomeBreakdown,
  projectedPotGbp = Infinity,
  taxFreeAlreadyTaken = 0
): number {
  const pot = Math.min(
    breakdown.defined_contribution_annual ?? 0,
    projectedPotGbp
  );
  const gross =
    (breakdown.state_pension_annual ?? 0) +
    (breakdown.defined_benefit_annual ?? 0) +
    pot;
  const taxFree = taxFreePart(pot, taxFreeAlreadyTaken);
  const noPay = { gross: 0, contribution: 0, method: 'net_pay' as const };
  return gross - pensionIncomeTax(noPay, gross - taxFree);
}

/** Growth above the forecast's inflation, as a yearly multiplier. */
const realGrowth = ({ forecast }: CashflowPerson) =>
  (1 + (forecast.investment_growth_pct ?? 0) / 100) /
  (1 + (forecast.inflation_pct ?? 0) / 100);

/** Each person's pot as the forecast projects it at their retirement. */
export const startingPots = (
  people: CashflowPerson[],
  drawdown: Drawdown = DEFAULT_DRAWDOWN
): Pot[] =>
  people.map((person) => ({
    owner: person.owner,
    holder: person.owner,
    balance: person.forecast.projected_pot_gbp,
    annualDraw:
      person.forecast.retirement_income_breakdown
        ?.defined_contribution_annual ?? 0,
    growth: realGrowth(person),
    passedAtAge: null,
    taxFreeUsed: 0,
    empty: false,
    lumpSumAllowance: drawdown.lumpSumAllowance,
    stagedYears:
      drawdown.taxFreeCash === 'staged' ? drawdown.taxFreeYears : null,
    instalment: null,
    instalmentsLeft: 0,
  }));

type Holder = { owner: string; age: number; status: CashflowStatus };

/**
 * Pots held by someone whose plan has ended go to the one still living.
 * The household model has at most two people, so the first person whose plan
 * has not ended is the survivor; with one person there is nobody to pass to.
 */
export function passOnPots(pots: Pot[], people: Holder[]): void {
  const survivor = people.find((person) => person.status !== 'ended');
  if (!survivor) return;
  for (const pot of pots) {
    const holder = people.find((person) => person.owner === pot.holder);
    if (holder?.status !== 'ended') continue;
    pot.holder = survivor.owner;
    pot.passedAtAge ??= holder.age;
  }
}

function taxablePart(pot: Pot, paid: number): number {
  if (pot.passedAtAge !== null) {
    return pot.passedAtAge >= INHERITED_TAXED_FROM_AGE ? paid : 0;
  }
  // Staged tax-free cash is paid separately, so everything drawn is taxable.
  if (pot.stagedYears !== null) return paid;
  const crystallised = Math.min(paid, pot.crystallised ?? 0);
  if (crystallised > 0) pot.crystallised! -= crystallised;
  const taxFree = taxFreePart(
    paid - crystallised,
    pot.taxFreeUsed,
    pot.lumpSumAllowance
  );
  pot.taxFreeUsed += taxFree;
  return paid - taxFree;
}

/**
 * This year's instalment of staged tax-free cash from the pots `holder` can
 * draw, which is paid whether or not spending needs it. The total is 25% of
 * the pot when its first instalment is due, capped by what is left of the lump
 * sum allowance, shared equally over the chosen years. Pots on the default
 * rule, passed-on pots and empty pots pay none. Returns the cash paid.
 */
export function takeTaxFreeCash(
  pots: Pot[],
  holder: string,
  canDraw: boolean,
  share = 1
): number {
  let paid = 0;
  for (const pot of pots) {
    const open =
      pot.stagedYears !== null &&
      pot.holder === holder &&
      pot.passedAtAge === null &&
      canDraw &&
      !pot.empty;
    if (!open || pot.stagedYears === null) continue;
    if (pot.instalment === null) {
      const total = Math.min(
        pot.balance * TAX_FREE_SHARE,
        Math.max(0, pot.lumpSumAllowance - pot.taxFreeUsed)
      );
      pot.instalment = total / pot.stagedYears;
      pot.instalmentsLeft = pot.stagedYears;
    }
    const years = Math.min(share, pot.instalmentsLeft);
    if (years <= 1e-9) continue;
    const amount = Math.min(pot.instalment * years, Math.max(pot.balance, 0));
    pot.balance -= amount;
    pot.taxFreeUsed += amount;
    pot.instalmentsLeft -= years;
    paid += amount;
  }
  return paid;
}

/**
 * One year's draw from the pots `holder` can draw: their own once they can
 * access it, and any passed to them. What is left then grows for the year.
 *
 * `canDraw` says whether the holder may draw their own pot yet: retiring
 * before the pension access age leaves it locked (#11608). `share` is the
 * part of the year still to come, so a table built mid-year draws only that
 * part and grows the rest for it (#11568). `need` is the after-tax spending
 * shortfall the pot has to cover; when it is omitted the old illustrative
 * annuity draw is used for callers without a spending target (#11590).
 * `grow` is false while the spending shortfall is being topped up, so one
 * year's growth is applied once rather than per pass.
 */
export function drawPots(
  pots: Pot[],
  holder: string,
  canDraw: boolean,
  share = 1,
  need?: number,
  grow = true
) {
  const result = {
    paid: 0,
    taxable: 0,
    potEmpty: false,
    emptied: [] as string[],
  };
  for (const pot of pots) {
    if (pot.holder !== holder || (pot.passedAtAge === null && !canDraw)) {
      continue;
    }
    // An emptied pot stays empty: growth on a residual must not restart it,
    // but it is still one of this holder's empty pots.
    if (pot.empty) {
      result.potEmpty = true;
      continue;
    }
    const wanted =
      need === undefined
        ? pot.annualDraw * share
        : Math.max(need - result.paid, 0);
    const paid = Math.min(wanted, pot.balance);
    const shortfall =
      need === undefined && share > 0
        ? pot.annualDraw - paid / share
        : wanted - paid;
    if (share > 0 && shortfall > 0.005) {
      pot.empty = true;
      result.emptied.push(pot.owner);
    }
    result.paid += paid;
    result.taxable += taxablePart(pot, paid);
    result.potEmpty ||= pot.empty;
    pot.balance -= paid;
    if (grow) growPots([pot], share);
  }
  return result;
}

/** Apply one year's real growth to every pot, once the year's draws are done. */
export function growPots(pots: Pot[], share = 1): void {
  for (const pot of pots) {
    pot.balance *= pot.growth ** share;
    if (pot.crystallised) pot.crystallised *= pot.growth ** share;
  }
}

/**
 * What must be withdrawn from `pot` for `taxable` of it to be taxable income:
 * more than that while 25% of each draw is still tax-free, the same amount once
 * the lump sum allowance is used or when tax-free cash is staged separately.
 * A passed-on pot is wholly taxable or, if tax-free, never reaches the figure.
 */
export function grossForTaxable(pot: Pot, taxable: number): number {
  if (pot.passedAtAge !== null) {
    return pot.passedAtAge >= INHERITED_TAXED_FROM_AGE ? taxable : Infinity;
  }
  if (pot.stagedYears !== null) return taxable;
  const crystallised = Math.min(taxable, pot.crystallised ?? 0);
  const rest = taxable - crystallised;
  const free = Math.max(0, pot.lumpSumAllowance - pot.taxFreeUsed);
  const gross = rest / (1 - TAX_FREE_SHARE);
  return (
    crystallised + (gross * TAX_FREE_SHARE <= free ? gross : rest + free)
  );
}

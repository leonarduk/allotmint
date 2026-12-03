import type { PensionIncomeBreakdown } from '../api';
import type { CashflowPerson, CashflowStatus } from './pensionCashflow';
import { pensionIncomeTax } from './takeHomePay';

/** Share of each draw from a person's own pot that is free of income tax. */
export const TAX_FREE_SHARE = 0.25;
/** The most a person can usually take tax-free in total (gov.uk, 2026/27). */
export const LUMP_SUM_ALLOWANCE = 268_275;
/** From this age at death, whoever inherits a pot pays income tax on it. */
const INHERITED_TAXED_FROM_AGE = 75;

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
};

/** A year of retirement income after tax, from the forecast's breakdown. */
export function netRetirementIncome(breakdown: PensionIncomeBreakdown): number {
  const pot = breakdown.defined_contribution_annual ?? 0;
  const gross =
    (breakdown.state_pension_annual ?? 0) +
    (breakdown.defined_benefit_annual ?? 0) +
    pot;
  const taxFree = Math.min(pot * TAX_FREE_SHARE, LUMP_SUM_ALLOWANCE);
  const noPay = { gross: 0, contribution: 0, method: 'net_pay' as const };
  return gross - pensionIncomeTax(noPay, gross - taxFree);
}

/** Growth above the forecast's inflation, as a yearly multiplier. */
const realGrowth = ({ forecast }: CashflowPerson) =>
  (1 + (forecast.investment_growth_pct ?? 0) / 100) /
  (1 + (forecast.inflation_pct ?? 0) / 100);

/** Each person's pot as the forecast projects it at their retirement. */
export const startingPots = (people: CashflowPerson[]): Pot[] =>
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
  }));

type Holder = { owner: string; age: number; status: CashflowStatus };

/** Pots held by someone whose plan has ended go to the one still living. */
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
  const taxFree = Math.min(
    paid * TAX_FREE_SHARE,
    LUMP_SUM_ALLOWANCE - pot.taxFreeUsed
  );
  pot.taxFreeUsed += taxFree;
  return paid - taxFree;
}

/**
 * One year's draw from the pots `holder` can draw: their own once retired,
 * and any passed to them. What is left then grows for the year.
 */
export function drawPots(pots: Pot[], holder: string, retired: boolean) {
  const result = {
    paid: 0,
    taxable: 0,
    potEmpty: false,
    emptied: [] as string[],
  };
  for (const pot of pots) {
    if (pot.holder !== holder || (pot.passedAtAge === null && !retired)) {
      continue;
    }
    const paid = Math.min(pot.annualDraw, pot.balance);
    if (!pot.empty && pot.annualDraw - paid > 0.005) {
      pot.empty = true;
      result.emptied.push(pot.owner);
    }
    result.paid += paid;
    result.taxable += taxablePart(pot, paid);
    result.potEmpty ||= pot.empty;
    pot.balance = (pot.balance - paid) * pot.growth;
  }
  return result;
}

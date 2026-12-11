// Income other than pensions and salary: part-time pay, rent and the like
// (#12127). `backend/pension_page/other_income.py` mirrors these rules.

import type { PensionOtherIncome } from '../api';
import { nationalInsurance } from './takeHomePay';
import {
  MONEY_PURCHASE_ANNUAL_ALLOWANCE_GBP,
  PENSION_ANNUAL_ALLOWANCE_GBP,
} from './ukPensionFigures';

/** Contributions stop attracting tax relief from this age. */
const CONTRIBUTION_AGE_LIMIT = 75;

export type OtherIncomePerson = {
  year: number;
  age: number;
  /** Contributions from earnings are only paid in once pay has stopped. */
  retired: boolean;
  paysNationalInsurance: boolean;
  /** True once taxable money has been drawn from a pension. */
  accessed: boolean;
};

export type OtherIncomeLine = { item: string; amount: number };

/** One person's other income for a year, at the whole year's rate. */
export type OtherIncomeYear = {
  gross: number;
  /** Added to taxable income: gross less the person's own contribution. */
  taxable: number;
  nationalInsurance: number;
  /** Their own contribution, taken from the earnings. */
  contribution: number;
  /** Paid into the pot by an employer; never received as income. */
  employer: number;
  lines: OtherIncomeLine[];
};

const isActive = (item: PensionOtherIncome, year: number) =>
  (item.start_year == null || year >= item.start_year) &&
  (item.end_year == null || year <= item.end_year);

/** What each side can still pay into the pot from this line. */
function contributions(
  item: PensionOtherIncome,
  person: OtherIncomePerson,
  room: number
) {
  const allowed =
    item.type === 'earnings' &&
    person.retired &&
    person.age < CONTRIBUTION_AGE_LIMIT;
  if (!allowed) return { own: 0, employer: 0 };
  const own = Math.min(item.contribution_annual ?? 0, item.amount, room);
  const employer = Math.min(item.employer_contribution_annual ?? 0, room - own);
  return { own, employer };
}

/**
 * The lines being received in `person.year`. Earnings pay National Insurance
 * below State Pension age, each job against its own threshold; rent and other
 * taxable income pay income tax only. The person's own contribution comes out
 * of taxable pay (a net pay arrangement), and both sides together are limited
 * to the annual allowance, or the money purchase one once `accessed`.
 */
export function otherIncomeIn(
  items: PensionOtherIncome[] | undefined,
  person: OtherIncomePerson
): OtherIncomeYear {
  const total: OtherIncomeYear = {
    gross: 0,
    taxable: 0,
    nationalInsurance: 0,
    contribution: 0,
    employer: 0,
    lines: [],
  };
  let room = person.accessed
    ? MONEY_PURCHASE_ANNUAL_ALLOWANCE_GBP
    : PENSION_ANNUAL_ALLOWANCE_GBP;
  for (const item of items ?? []) {
    if (!isActive(item, person.year)) continue;
    const paid = contributions(item, person, room);
    room -= paid.own + paid.employer;
    const insurance =
      item.type === 'earnings' && person.paysNationalInsurance
        ? nationalInsurance(item.amount)
        : 0;
    total.gross += item.amount;
    total.taxable += item.type === 'tax_free' ? 0 : item.amount - paid.own;
    total.nationalInsurance += insurance;
    total.contribution += paid.own;
    total.employer += paid.employer;
    total.lines.push(
      { item: `Other income - ${item.label}`, amount: item.amount },
      { item: 'Pension contribution from other income', amount: -paid.own },
      { item: 'National Insurance on other income', amount: -insurance }
    );
  }
  return total;
}

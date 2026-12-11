// Income tax and employee (Class 1) National Insurance in England, Wales and
// Northern Ireland. Scottish income tax bands are not modelled. The figures and
// their tax year come from the rules table (taxRules.generated.ts).

import { TAX_RULES } from './taxRules.generated';

const PERSONAL_ALLOWANCE = TAX_RULES.personalAllowanceGbp.value;
const ALLOWANCE_TAPER_FROM = TAX_RULES.allowanceTaperFromGbp.value;
const BASIC_RATE_BAND = TAX_RULES.basicRateBandGbp.value;
const ADDITIONAL_RATE_FROM = TAX_RULES.additionalRateFromGbp.value;
const BASIC_RATE = TAX_RULES.basicRate.value;
const HIGHER_RATE = TAX_RULES.higherRate.value;
const ADDITIONAL_RATE = TAX_RULES.additionalRate.value;
const NI_PRIMARY_THRESHOLD = TAX_RULES.niPrimaryThresholdGbp.value;
const NI_UPPER_LIMIT = TAX_RULES.niUpperLimitGbp.value;
const NI_MAIN_RATE = TAX_RULES.niMainRate.value;
const NI_UPPER_RATE = TAX_RULES.niUpperRate.value;
/** From April of this year only the capped sacrificed salary avoids NI. */
const SACRIFICE_NI_CAP_FROM_YEAR = TAX_RULES.sacrificeNiCapFromYear.value;
const SACRIFICE_NI_CAP = TAX_RULES.sacrificeNiCapGbp.value;

export type PensionMethod = 'salary_sacrifice' | 'net_pay' | 'relief_at_source';

export const PENSION_METHODS: PensionMethod[] = [
  'net_pay',
  'salary_sacrifice',
  'relief_at_source',
];

export type PayInput = {
  gross: number;
  /** What reaches the pension from this person in a year, tax relief included. */
  contribution: number;
  method: PensionMethod;
  /** False from State Pension age. */
  paysNationalInsurance: boolean;
  year: number;
};

export type TakeHome = {
  /** What the contribution takes out of pay. */
  pension: number;
  incomeTax: number;
  nationalInsurance: number;
  takeHome: number;
};

/**
 * `extension` widens the lower bands by a relief at source contribution. That
 * is how relief above the basic rate is given, once the saver claims it. It is
 * the gross contribution, not just the basic-rate relief the provider claims
 * (Finance Act 2004 s.192(4)).
 */
function incomeTax(
  taxablePay: number,
  adjustedNet: number,
  extension: number,
  personalAllowance = PERSONAL_ALLOWANCE
) {
  const allowance = Math.max(
    0,
    personalAllowance - Math.max(0, adjustedNet - ALLOWANCE_TAPER_FROM) / 2
  );
  const taxable = Math.max(0, taxablePay - allowance);
  const basicTop = BASIC_RATE_BAND + extension;
  const higherTop = ADDITIONAL_RATE_FROM + extension;
  return (
    BASIC_RATE * Math.min(taxable, basicTop) +
    HIGHER_RATE * Math.max(0, Math.min(taxable, higherTop) - basicTop) +
    ADDITIONAL_RATE * Math.max(0, taxable - higherTop)
  );
}

/** A year's employee National Insurance on `pay` from one job. */
export const nationalInsurance = (pay: number) =>
  NI_MAIN_RATE *
    Math.max(0, Math.min(pay, NI_UPPER_LIMIT) - NI_PRIMARY_THRESHOLD) +
  NI_UPPER_RATE * Math.max(0, pay - NI_UPPER_LIMIT);

function niablePay({ gross, method, year }: PayInput, contribution: number) {
  if (method !== 'salary_sacrifice') return gross;
  const stillCharged =
    year >= SACRIFICE_NI_CAP_FROM_YEAR
      ? Math.max(0, contribution - SACRIFICE_NI_CAP)
      : 0;
  return gross - contribution + stillCharged;
}

type TaxedPay = Pick<PayInput, 'gross' | 'contribution' | 'method'> & {
  /** Overrides the standard personal allowance, which is a plan setting. */
  personalAllowance?: number;
};

/** Income tax on pay plus `other` taxable income received the same year. */
function incomeTaxOnPay(
  { gross, method, personalAllowance, ...pay }: TaxedPay,
  other: number
) {
  const contribution = Math.min(pay.contribution, gross);
  const atSource = method === 'relief_at_source';
  // `contribution` includes any tax relief (see PayInput): at source the saver
  // pays only 80% of it. That gross figure reduces adjusted net income, which
  // sets the allowance taper, and also extends the bands. Taxable pay is not
  // reduced at source. https://www.gov.uk/guidance/adjusted-net-income
  return incomeTax(
    (atSource ? gross : gross - contribution) + other,
    gross - contribution + other,
    atSource ? contribution : 0,
    personalAllowance
  );
}

/**
 * The extra income tax on `pension` income received on top of any pay. No
 * National Insurance is due on pension income.
 */
export const pensionIncomeTax = (pay: TaxedPay, pension: number) =>
  incomeTaxOnPay(pay, pension) - incomeTaxOnPay(pay, 0);

/** A year's pay after the person's pension contribution, income tax and NI. */
export function takeHomePay(input: PayInput): TakeHome {
  const { gross, method } = input;
  const contribution = Math.min(input.contribution, gross);
  const atSource = method === 'relief_at_source';
  const tax = incomeTaxOnPay(input, 0);
  // At source the saver pays 80% and the provider claims the rest.
  const pension = atSource ? contribution * (1 - BASIC_RATE) : contribution;
  const ni = input.paysNationalInsurance
    ? nationalInsurance(niablePay(input, contribution))
    : 0;
  return {
    pension,
    incomeTax: tax,
    nationalInsurance: ni,
    takeHome: gross - pension - tax - ni,
  };
}

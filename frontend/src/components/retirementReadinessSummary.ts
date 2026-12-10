import type {
  PensionForecastSettings,
  RetirementReadinessInputs,
} from '../api';

// Plain-language helpers for the readiness card (#11870): which inputs the
// owner has since changed on the page, and what the run does and does not
// count. Pure so they can be tested without rendering.

export type StaleInput = {
  key: 'retirement_age' | 'death_age' | 'state_pension_annual';
  run: number;
  saved: number;
};

const COMPARED = [
  'retirement_age',
  'death_age',
  'state_pension_annual',
] as const;

/** Saved page settings that differ from what the stored run used. */
export function staleInputs(
  inputs: RetirementReadinessInputs,
  saved: PensionForecastSettings | null
): StaleInput[] {
  if (!saved) return [];
  const stale: StaleInput[] = [];
  for (const key of COMPARED) {
    const savedValue = saved[key];
    // An unset field means "use the default", which the run already resolved.
    if (savedValue === undefined || savedValue === null) continue;
    const run = inputs[key];
    // A report stored before this field existed cannot be compared.
    if (run === undefined) continue;
    if (run !== savedValue) stale.push({ key, run, saved: savedValue });
  }
  return stale;
}

/** English wording for each scope-list item, the t() fallback for its key. */
export const SCOPE_PART_DEFAULTS = {
  pot: 'your pension pot',
  statePension: 'State Pension',
  definedBenefit: 'defined benefit pensions',
  savings: 'savings and ISAs',
  lumpSums: 'lump sums',
  partner: 'your partner',
  tax: 'tax',
} as const;

export type ScopePart = keyof typeof SCOPE_PART_DEFAULTS;

/**
 * What the run counts, from its own stored inputs, as
 * `retirementReadiness.part.*` keys for the caller to translate.
 */
export function includedParts(inputs: RetirementReadinessInputs) {
  const included: ScopePart[] = ['pot'];
  if (inputs.state_pension_annual) included.push('statePension');
  if (inputs.db_pensions?.length) included.push('definedBenefit');
  const excluded: ScopePart[] = ['savings', 'lumpSums', 'partner', 'tax'];
  if (!inputs.state_pension_annual) excluded.unshift('statePension');
  if (!inputs.db_pensions?.length) excluded.unshift('definedBenefit');
  return { included, excluded };
}

/** "a, b and c", with the conjunction and separators of the given language. */
export function joinList(items: string[], language = 'en'): string {
  // Plain 'en' formats as US English, which adds a comma before "and".
  const locale = language.startsWith('en') ? 'en-GB' : language;
  return new Intl.ListFormat(locale).format(items);
}

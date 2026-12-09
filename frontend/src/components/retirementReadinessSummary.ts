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

/** What the run counts, from its own stored inputs. */
export function includedParts(inputs: RetirementReadinessInputs) {
  const included = ['your pension pot'];
  if (inputs.state_pension_annual) included.push('State Pension');
  if (inputs.db_pensions?.length) included.push('defined benefit pensions');
  const excluded = ['savings and ISAs', 'lump sums', 'your partner', 'tax'];
  if (!inputs.state_pension_annual) excluded.unshift('State Pension');
  if (!inputs.db_pensions?.length) excluded.unshift('defined benefit pensions');
  return { included, excluded };
}

export function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

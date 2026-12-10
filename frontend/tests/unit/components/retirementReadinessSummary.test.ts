import { describe, expect, it } from 'vitest';
import {
  includedParts,
  joinList,
  SCOPE_PART_DEFAULTS,
  staleInputs,
} from '@/components/retirementReadinessSummary';
import en from '@/locales/en/translation.json';

const inputs = { pot_gbp: 1, retirement_age: 56, death_age: 86 };

describe('staleInputs', () => {
  it('flags retirement age and plan-until age saved since the run', () => {
    expect(staleInputs(inputs, { retirement_age: 57, death_age: 90 })).toEqual([
      { key: 'retirement_age', run: 56, saved: 57 },
      { key: 'death_age', run: 86, saved: 90 },
    ]);
  });
  it('does not flag a fresh run, which used exactly the saved values', () => {
    expect(staleInputs(inputs, { retirement_age: 56, death_age: 86 })).toEqual(
      []
    );
  });
  it('skips a field the stored run lacks', () => {
    expect(
      staleInputs({ pot_gbp: 1 } as never, { state_pension_annual: 5 })
    ).toEqual([]);
  });
  it('ignores matching, unset or unavailable settings', () => {
    expect(staleInputs(inputs, { retirement_age: 56 })).toEqual([]);
    expect(staleInputs(inputs, {})).toEqual([]);
    expect(staleInputs(inputs, null)).toEqual([]);
  });
});

describe('includedParts', () => {
  it('lists State Pension and DB pensions only when the run used them', () => {
    const none = includedParts(inputs);
    expect(none.included).toEqual(['pot']);
    expect(none.excluded).toContain('statePension');
    const some = includedParts({
      ...inputs,
      state_pension_annual: 11000,
      db_pensions: [{ name: 'A', annual_income_gbp: 1, from_age: 60 }],
    });
    expect(some.included).toEqual(['pot', 'statePension', 'definedBenefit']);
    expect(some.excluded).toEqual(['savings', 'lumpSums', 'partner', 'tax']);
  });
  it('has English wording matching each fallback, so no key is misspelt', () => {
    expect(en.retirementReadiness.part).toEqual(SCOPE_PART_DEFAULTS);
  });
  it('joins lists in prose', () => {
    expect(joinList(['a', 'b', 'c'])).toBe('a, b and c');
    expect(joinList(['a'])).toBe('a');
    expect(joinList([])).toBe('');
  });
  it("uses the language's conjunction, and no serial comma in English", () => {
    expect(joinList(['a', 'b', 'c'], 'en-US')).toBe('a, b and c');
    expect(joinList(['a', 'b', 'c'], 'de')).toBe('a, b und c');
    // Spanish "y" becomes "e" before an i- sound.
    expect(joinList(['a', 'impuestos'], 'es')).toBe('a e impuestos');
  });
});

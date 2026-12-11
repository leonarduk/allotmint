import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';

import { agesProblem, isAmountText } from '@/components/planSetup/validation';

// Echo the key and its values, so each case shows which message it gave.
const t = ((key: string, values?: object) =>
  values ? `${key} ${JSON.stringify(values)}` : key) as unknown as TFunction;

describe('setup entry checks (#12078)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 6));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('takes a blank or a finite amount of 0 or more', () => {
    expect(isAmountText('')).toBe(true);
    expect(isAmountText('0')).toBe(true);
    expect(isAmountText('11500.50')).toBe(true);
    expect(isAmountText('-1')).toBe(false);
    expect(isAmountText('1e999')).toBe(false);
    expect(isAmountText('abc')).toBe(false);
  });

  it('takes a retirement age from the current age to before the death age', () => {
    // The forecast refuses anything else (backend/routes/pension.py).
    expect(agesProblem(t, '1980-05-01', '46', 90)).toBeNull();
    expect(agesProblem(t, '1980-05-01', '89', 90)).toBeNull();
    expect(agesProblem(t, '1980-05-01', '', 90)).toBeNull();
    expect(agesProblem(t, '1980-05-01', '45', 90)).toBe(
      'planSetup.ages.badAge {"min":46,"max":89}'
    );
    expect(agesProblem(t, '1980-05-01', '90', 90)).toBe(
      'planSetup.ages.badAge {"min":46,"max":89}'
    );
    expect(agesProblem(t, '1980-05-01', '60.5', 90)).not.toBeNull();
    // Settings take no retirement age over 100, whatever the death age.
    expect(agesProblem(t, '1980-05-01', '101', 110)).toBe(
      'planSetup.ages.badAge {"min":46,"max":100}'
    );
    expect(agesProblem(t, '1980-05-01', '100', 110)).toBeNull();
    // A low saved death age lowers the ceiling with it.
    expect(agesProblem(t, '1980-05-01', '50', 50)).toBe(
      'planSetup.ages.badAge {"min":46,"max":49}'
    );
  });

  it('refuses a date of birth before 1900 or after today', () => {
    expect(agesProblem(t, '1899-12-31', '', 90)).toBe('planSetup.ages.badDob');
    expect(agesProblem(t, '2026-10-07', '', 90)).toBe('planSetup.ages.badDob');
    expect(agesProblem(t, '', '60', 90)).toBeNull();
  });
});

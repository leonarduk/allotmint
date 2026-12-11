import { describe, expect, it } from 'vitest';
import { formatMoneyTick } from '@/lib/chartTheme';

describe('formatMoneyTick', () => {
  it.each([
    [0, '£0'],
    [900, '£900'],
    [450000, '£450K'],
    [1350000, '£1.35M'],
    [-20000, '-£20K'],
  ])('writes %i as %s', (value, expected) => {
    // ICU versions differ on whether the thousands suffix is "K" or "k".
    expect(formatMoneyTick(value, 'en-GB').toUpperCase()).toBe(expected);
  });
});

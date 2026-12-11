import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import TaxRulesWarning from '@/components/TaxRulesWarning';
import { taxYearAfterRules } from '@/utils/taxRulesStatus';

describe('out-of-date tax rules warning (#12099)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    // Before the rules year there is nothing to warn about either.
    [new Date(2025, 0, 1), null],
    [new Date(2026, 3, 6), null],
    [new Date(2027, 3, 5, 23, 59), null],
    [new Date(2027, 3, 6, 0, 1), '2027/28'],
    [new Date(2028, 0, 1), '2027/28'],
  ])('reads %s as %s', (today, expected) => {
    expect(taxYearAfterRules(today)).toBe(expected);
  });

  it('shows nothing in the rules tax year', () => {
    vi.setSystemTime(new Date(2027, 3, 5));
    render(<TaxRulesWarning />);
    expect(screen.queryByTestId('tax-rules-warning')).toBeNull();
  });

  it('states both tax years once the rules year is over', () => {
    vi.setSystemTime(new Date(2027, 3, 6));
    render(<TaxRulesWarning />);
    expect(screen.getByTestId('tax-rules-warning')).toHaveTextContent(
      i18n.t('taxRules.outOfDate', {
        rulesYear: '2026/27',
        currentYear: '2027/28',
      })
    );
  });
});

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { FundChargesSummary } from '@/components/FundChargesSummary';
import type { AllInCostPart } from '@/types';

vi.mock('@/hooks/useReportingCurrency', () => ({
  useReportingCurrency: () => ({
    format: (v: number) => `£${v.toFixed(2)}`,
  }),
}));

const charges = {
  weightedChargePct: null,
  annualCostGbp: null,
  holdingCount: 2,
  unknownCount: 2,
};

function part(overrides: Partial<AllInCostPart> = {}): AllInCostPart {
  return {
    value_gbp: 10000,
    fund_charges_gbp: null,
    known_value_gbp: 0,
    unknown_value_gbp: 10000,
    holding_count: 2,
    unknown_count: 2,
    dealing_fees_gbp: 14,
    account_charges_gbp: 0,
    trade_count: 3,
    trades_without_fee_data: 0,
    known_cost_gbp: 14,
    known_cost_pct: 0.14,
    complete: false,
    ...overrides,
  };
}

describe('FundChargesSummary all-in cost', () => {
  it('labels the percentage as fees paid only while fund charges are unknown', () => {
    render(<FundChargesSummary charges={charges} allInCost={part()} />);
    const value = screen.getByTestId('fund-charges-all-in-value');
    expect(value.textContent).toContain('fees paid only');
    expect(value.textContent).not.toContain('incomplete');
    expect(screen.getByTestId('fund-charges-all-in-unknown')).toBeTruthy();
  });

  it('says both fees paid only and incomplete when trades also lack fee data', () => {
    render(
      <FundChargesSummary
        charges={charges}
        allInCost={part({ trades_without_fee_data: 1 })}
      />
    );
    const value = screen.getByTestId('fund-charges-all-in-value');
    expect(value.textContent).toContain('fees paid only, incomplete');
  });

  it('does not add the fees-only label once fund charges are known', () => {
    render(
      <FundChargesSummary
        charges={charges}
        allInCost={part({
          fund_charges_gbp: 20,
          known_cost_gbp: 34,
          known_cost_pct: 0.34,
          unknown_count: 0,
          unknown_value_gbp: 0,
          complete: true,
        })}
      />
    );
    const value = screen.getByTestId('fund-charges-all-in-value');
    expect(value.textContent).toContain('0.34');
    expect(value.textContent).not.toContain('fees paid only');
    expect(value.textContent).not.toContain('incomplete');
  });

  it('keeps the incomplete label when fund charges are known but trades lack fee data', () => {
    render(
      <FundChargesSummary
        charges={charges}
        allInCost={part({
          fund_charges_gbp: 20,
          known_cost_gbp: 34,
          known_cost_pct: 0.34,
          unknown_count: 0,
          unknown_value_gbp: 0,
          trades_without_fee_data: 1,
          complete: false,
        })}
      />
    );
    const value = screen.getByTestId('fund-charges-all-in-value');
    expect(value.textContent).toContain('incomplete');
    expect(value.textContent).not.toContain('fees paid only');
  });
});

describe('FundChargesSummary account links', () => {
  it('links a row that names no owner to the owner shown', () => {
    render(
      <MemoryRouter>
        <FundChargesSummary
          charges={charges}
          allInCost={part()}
          allInAccounts={[
            part({ account: 'isa' }),
            part({ owner: '', account: 'cash' }),
            part({ owner: 'sam', account: 'sipp' }),
          ]}
          owner="alex"
        />
      </MemoryRouter>
    );
    // The list sits in a closed <details>, so look past visibility.
    const link = (name: string) =>
      screen.getByRole('link', { name, hidden: true });
    expect(link('isa')).toHaveAttribute(
      'href',
      '/accounts?owner=alex&account=isa'
    );
    expect(link('cash')).toHaveAttribute(
      'href',
      '/accounts?owner=alex&account=cash'
    );
    expect(link('sipp')).toHaveAttribute(
      'href',
      '/accounts?owner=sam&account=sipp'
    );
  });
});

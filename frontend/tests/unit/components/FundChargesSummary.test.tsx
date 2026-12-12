import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FundChargesSummary } from '@/components/FundChargesSummary';
import { computeFundCharges } from '@/lib/fundCharges';
import type { Account, AllInCostPart } from '@/types';

describe('FundChargesSummary (#7834)', () => {
  it('shows the weighted charge, annual cost and the unknown-data note', () => {
    render(
      <FundChargesSummary
        charges={{
          weightedChargePct: 0.4,
          annualCostGbp: 16,
          holdingCount: 3,
          unknownCount: 1,
        }}
      />
    );
    expect(screen.getByTestId('fund-charges-weighted')).toHaveTextContent(
      '0.40%'
    );
    expect(screen.getByTestId('fund-charges-annual')).toHaveTextContent('16');
    expect(
      screen.getByText(/1 of 3 holdings with no fee data in the accounts shown/)
    ).toBeInTheDocument();
  });

  it('renders a weighted % (not Unknown) from backend-shaped holdings', () => {
    // Same holdings as tests/test_fund_charges_e2e.py builds via the real
    // instrument catalogue: one fund at 0.22%, one with no fee data, cash.
    const accounts = [
      {
        account_type: 'isa',
        currency: 'GBP',
        value_estimate_gbp: 1600,
        holdings: [
          {
            ticker: 'VWRL.L',
            name: 'All-World Fund',
            units: 10,
            market_value_gbp: 1000,
            ongoing_charge_pct: 0.22,
          },
          {
            ticker: 'NOFEE.L',
            name: 'No Fee Data',
            units: 5,
            market_value_gbp: 500,
            ongoing_charge_pct: null,
          },
          {
            ticker: 'CASH.GBP',
            name: 'Cash',
            units: 100,
            market_value_gbp: 100,
            instrument_type: 'cash',
          },
        ],
      },
    ] as unknown as Account[];

    render(<FundChargesSummary charges={computeFundCharges(accounts)} />);

    const weighted = screen.getByTestId('fund-charges-weighted');
    expect(weighted).toHaveTextContent('0.22%');
    expect(weighted).not.toHaveTextContent('Unknown');
    expect(screen.getByTestId('fund-charges-annual')).toHaveTextContent('2.20');
    expect(
      screen.getByText(/1 of 2 holdings with no fee data/)
    ).toBeInTheDocument();
  });

  it('renders unknown, never 0%, when no charge is known', () => {
    render(
      <FundChargesSummary
        charges={{
          weightedChargePct: null,
          annualCostGbp: null,
          holdingCount: 2,
          unknownCount: 2,
        }}
      />
    );
    expect(screen.getByTestId('fund-charges-weighted')).toHaveTextContent(
      'Unknown'
    );
    expect(screen.getByTestId('fund-charges-annual')).toHaveTextContent(
      'Unknown'
    );
    expect(screen.queryByText('0.00%')).not.toBeInTheDocument();
  });

  it('shows the all-in cost with unknowns kept apart (#10482)', () => {
    const part: AllInCostPart = {
      value_gbp: 20000,
      fund_charges_gbp: 60,
      known_value_gbp: 15000,
      unknown_value_gbp: 4000,
      holding_count: 3,
      unknown_count: 1,
      dealing_fees_gbp: 14.95,
      account_charges_gbp: 20,
      trade_count: 3,
      trades_without_fee_data: 1,
      known_cost_gbp: 94.95,
      known_cost_pct: 0.4748,
      complete: false,
    };
    render(
      <FundChargesSummary
        charges={{
          weightedChargePct: 0.4,
          annualCostGbp: 60,
          holdingCount: 3,
          unknownCount: 1,
        }}
        allInCost={part}
        allInAccounts={[
          { ...part, account: 'ISA' },
          { ...part, account: 'SIPP', complete: true },
        ]}
      />
    );
    expect(screen.getByTestId('fund-charges-all-in-value')).toHaveTextContent(
      /94\.95.*\(0\.47%\) - incomplete/
    );
    const unknown = screen.getByTestId('fund-charges-all-in-unknown');
    expect(unknown).toHaveTextContent(/4,000.*in 1 holdings with no fee data/);
    expect(unknown).toHaveTextContent('1 trade with no fee recorded');
    expect(
      screen.getByTestId('fund-charges-all-in-accounts').querySelectorAll('li')
    ).toHaveLength(2);
  });

  it('shows unknown fund charges in the all-in breakdown, not zero', () => {
    render(
      <FundChargesSummary
        charges={{
          weightedChargePct: null,
          annualCostGbp: null,
          holdingCount: 1,
          unknownCount: 1,
        }}
        allInCost={{
          value_gbp: 100,
          fund_charges_gbp: null,
          known_value_gbp: 0,
          unknown_value_gbp: 100,
          holding_count: 1,
          unknown_count: 1,
          dealing_fees_gbp: 0,
          account_charges_gbp: 0,
          trade_count: 0,
          trades_without_fee_data: 0,
          known_cost_gbp: 0,
          known_cost_pct: 0,
          complete: false,
        }}
      />
    );
    expect(screen.getByTestId('fund-charges-all-in')).toHaveTextContent(
      /Unknown fund charges/
    );
    // Nothing was counted, so the headline is unknown, not GBP 0 (#10482).
    expect(screen.getByTestId('fund-charges-all-in-value')).toHaveTextContent(
      /^Unknown$/
    );
    expect(
      screen.getByTestId('fund-charges-all-in-unknown')
    ).toBeInTheDocument();
  });

  it('splits stamp duty and FX out of trade fees, counting each once (#10493)', () => {
    const part: AllInCostPart = {
      value_gbp: 10000,
      fund_charges_gbp: 20,
      known_value_gbp: 10000,
      unknown_value_gbp: 0,
      holding_count: 1,
      unknown_count: 0,
      dealing_fees_gbp: 13,
      stamp_duty_gbp: 5,
      fx_charges_gbp: 2,
      account_charges_gbp: 10,
      trade_count: 1,
      trades_without_fee_data: 0,
      known_cost_gbp: 50,
      known_cost_pct: 0.5,
      complete: true,
    };
    render(
      <FundChargesSummary
        charges={{
          weightedChargePct: 0.2,
          annualCostGbp: 20,
          holdingCount: 1,
          unknownCount: 0,
        }}
        allInCost={part}
      />
    );
    // 13 + 5 + 2 trade fees + 10 account charges = 30 fees paid.
    expect(screen.getByTestId('fund-charges-all-in')).toHaveTextContent(
      /20\.00 fund charges \+ .*30\.00 fees paid/
    );
    const split = screen.getByTestId('fund-charges-all-in-fees-split');
    expect(split).toHaveTextContent(/13\.00 dealing/);
    expect(split).toHaveTextContent(/5\.00 stamp duty/);
    expect(split).toHaveTextContent(/2\.00 FX charges/);
    expect(split).toHaveTextContent(/10\.00 account charges/);
  });

  it('shows no fee split when no stamp duty or FX is recorded', () => {
    render(
      <FundChargesSummary
        charges={{
          weightedChargePct: 0.2,
          annualCostGbp: 20,
          holdingCount: 1,
          unknownCount: 0,
        }}
        allInCost={{
          value_gbp: 10000,
          fund_charges_gbp: 20,
          known_value_gbp: 10000,
          unknown_value_gbp: 0,
          holding_count: 1,
          unknown_count: 0,
          dealing_fees_gbp: 9.95,
          account_charges_gbp: 0,
          trade_count: 1,
          trades_without_fee_data: 0,
          known_cost_gbp: 29.95,
          known_cost_pct: 0.2995,
          complete: true,
        }}
      />
    );
    expect(
      screen.queryByTestId('fund-charges-all-in-fees-split')
    ).not.toBeInTheDocument();
  });

  it('renders nothing without any priced non-cash holdings', () => {
    const { container } = render(
      <FundChargesSummary
        charges={{
          weightedChargePct: null,
          annualCostGbp: null,
          holdingCount: 0,
          unknownCount: 0,
        }}
      />
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('FundChargesSummary unknown reason (#11891)', () => {
  it('explains why the charge is unknown and what to do', () => {
    render(
      <FundChargesSummary
        charges={{
          weightedChargePct: null,
          annualCostGbp: null,
          holdingCount: 2,
          unknownCount: 2,
        }}
      />
    );
    expect(
      screen.getByTestId('fund-charges-unknown-reason')
    ).toHaveTextContent(/Fund data proposals/);
  });

  it('omits the explanation when every charge is known', () => {
    render(
      <FundChargesSummary
        charges={{
          weightedChargePct: 0.2,
          annualCostGbp: 10,
          holdingCount: 1,
          unknownCount: 0,
        }}
      />
    );
    expect(screen.queryByTestId('fund-charges-unknown-reason')).toBeNull();
  });
});

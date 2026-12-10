import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RebalancePlan, RebalancePosition } from '@/types';
import StrategyCompare from '@/components/StrategyCompare';
import { alignInstruments, compareRows } from '@/lib/strategyCompare';

const mockGetRebalancePlan = vi.hoisted(() => vi.fn());
vi.mock('@/api', () => ({ getRebalancePlan: mockGetRebalancePlan }));

const position = (
  ticker: string,
  value: number,
  pct: number
): RebalancePosition => ({
  ticker,
  name: null,
  account_id: 'isa',
  account: 'ISA',
  value_gbp: value,
  pct,
});

function makePlan(
  holdings: RebalancePosition[],
  extra: Partial<RebalancePlan> = {}
): RebalancePlan {
  const value = holdings.reduce((sum, h) => sum + (h.value_gbp ?? 0), 0);
  return {
    policy: { targets: { equity: 80, bond: 20 }, tolerance_pct: 5 },
    total_value: value,
    classes: [
      {
        asset_class: 'equity',
        label: 'Equity',
        current_value: value,
        current_pct: 100,
        target_pct: 80,
        drift_pct: 20,
        in_band: false,
        holdings,
      },
    ],
    unclassified_value: 0,
    unclassified_pct: 0,
    unpriced_tickers: [],
    accounts: [],
    trades: [],
    unfunded_amount: 0,
    notes: [],
    ...extra,
  };
}

const alex = makePlan([
  position('ONLYA.L', 900, 90),
  position('BOTH.L', 100, 10),
]);
const joe = makePlan([
  position('BOTH.L', 300, 60),
  position('ONLYJ.L', 200, 40),
]);

describe('strategy comparison', () => {
  beforeEach(() => {
    mockGetRebalancePlan.mockReset();
    mockGetRebalancePlan.mockImplementation((owner: string) =>
      Promise.resolve(owner === 'alex' ? alex : joe)
    );
  });

  it('puts shared instruments first on one row and combines accounts', () => {
    const rows = alignInstruments(
      [position('X', 10, 1), position('Y', 5, 0.5), position('Y', 5, 0.5)],
      [position('Y', 7, 2)]
    );
    expect(rows.map((r) => r.ticker)).toEqual(['Y', 'X']);
    expect(rows[0].left).toMatchObject({ value: 10, pct: 1 });
    expect(rows[0].right).toMatchObject({ value: 7, pct: 2 });
    expect(rows[1].right).toBeNull();
  });

  it('treats a class one side lacks as empty and off target', () => {
    const bond = {
      asset_class: 'bond',
      label: 'Bond',
      current_value: 50,
      current_pct: 10,
      target_pct: 20,
      drift_pct: -10,
      in_band: false,
    };
    const rows = compareRows(
      makePlan([], { total_value: 500, classes: [bond] }),
      joe
    );
    const row = rows.find((r) => r.key === 'bond');
    expect(row?.right).toMatchObject({ value: 0, drift: -20, inBand: false });
  });

  it('measures both owners on the first owner’s targets', async () => {
    render(
      <MemoryRouter>
        <StrategyCompare
          owner="alex"
          other="joe"
          ownerName="Alex"
          otherName="Joe"
          accountIds={[]}
          basePlan={alex}
        />
      </MemoryRouter>
    );
    const shared = (await screen.findByText('BOTH.L')).closest('tr')!;
    expect(within(shared).getByText('£100.00')).toBeInTheDocument();
    expect(within(shared).getByText('£300.00')).toBeInTheDocument();
    // Left side omits targets_from so it matches the page's sleeve-aware plan.
    expect(mockGetRebalancePlan).toHaveBeenCalledWith('alex', []);
    expect(mockGetRebalancePlan).toHaveBeenCalledWith('joe', [], 'alex');

    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.queryByText('ONLYJ.L')).not.toBeInTheDocument();
    expect(screen.getByText('BOTH.L')).toBeInTheDocument();
  });

  it('left column equals basePlan figures for a sleeved owner', async () => {
    // The sleeved plan is what the page's drift table shows; the comparison
    // must request the same thing for the left owner (no targets_from).
    const sleeved = makePlan([
      position('SLEEVE.L', 750, 75),
      position('BOTH.L', 250, 25),
    ]);
    mockGetRebalancePlan.mockImplementation(
      (owner: string, _ids: string[] = [], targetsFrom?: string) =>
        Promise.resolve(owner === 'alex' ? (targetsFrom ? alex : sleeved) : joe)
    );
    render(
      <MemoryRouter>
        <StrategyCompare
          owner="alex"
          other="joe"
          ownerName="Alex"
          otherName="Joe"
          accountIds={[]}
          basePlan={sleeved}
        />
      </MemoryRouter>
    );
    const row = (await screen.findByText('SLEEVE.L')).closest('tr')!;
    expect(within(row).getByText('£750.00')).toBeInTheDocument();
    expect(screen.queryByText('ONLYA.L')).not.toBeInTheDocument();
    const leftCall = mockGetRebalancePlan.mock.calls.find(
      (c) => c[0] === 'alex'
    )!;
    expect(leftCall[2]).toBeUndefined();
  });

  it('narrows the compared owner to chosen accounts', async () => {
    const available = [
      { id: 'isa', label: 'ISA' },
      { id: 'sipp', label: 'SIPP' },
    ];
    mockGetRebalancePlan.mockImplementation(
      (owner: string, ids: string[] = []) =>
        Promise.resolve({
          ...(owner === 'alex' ? alex : joe),
          available_accounts: available,
          accounts: available
            .filter((a) => ids.length === 0 || ids.includes(a.id))
            .map((a) => ({ ...a, value: 0, cash: 0 })),
        })
    );
    render(
      <MemoryRouter>
        <StrategyCompare
          owner="alex"
          other="joe"
          ownerName="Alex"
          otherName="Joe"
          accountIds={['isa']}
          basePlan={alex}
        />
      </MemoryRouter>
    );
    expect(
      await screen.findByRole('columnheader', { name: 'Alex · ISA' })
    ).toBeInTheDocument();
    expect(screen.getByText('Joe · All accounts')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'SIPP' }));
    expect(
      await screen.findByRole('columnheader', { name: 'Joe · SIPP' })
    ).toBeInTheDocument();
    expect(mockGetRebalancePlan).toHaveBeenCalledWith('joe', ['sipp'], 'alex');
    expect(mockGetRebalancePlan).toHaveBeenCalledWith('alex', ['isa']);
  });

  it('shows no difference when a held instrument has no price', async () => {
    const unpriced = {
      ...position('NOPRICE.L', 0, 0),
      value_gbp: null,
      pct: null,
    };
    mockGetRebalancePlan.mockImplementation((owner: string) =>
      Promise.resolve(
        owner === 'alex'
          ? makePlan([unpriced])
          : makePlan([position('NOPRICE.L', 300, 60)])
      )
    );
    render(
      <MemoryRouter>
        <StrategyCompare
          owner="alex"
          other="joe"
          ownerName="Alex"
          otherName="Joe"
          accountIds={[]}
          basePlan={alex}
        />
      </MemoryRouter>
    );
    const row = (await screen.findByText('NOPRICE.L')).closest('tr')!;
    expect(within(row).getByText('No price')).toBeInTheDocument();
    expect(within(row).getAllByRole('cell').at(-1)).toHaveTextContent('—');
  });
});

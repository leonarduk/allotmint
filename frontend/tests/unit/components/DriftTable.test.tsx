import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import DriftTable, { DaysHeld } from '@/components/DriftTable';
import type { RebalancePlan, RebalancePosition } from '@/types';

// Built without `accounts`, as older backends sent positions: most tests here
// therefore also pin the single-account fallback in PositionItem.
const position = (
  ticker: string,
  account: string,
  value: number | null,
  name: string | null = null
): RebalancePosition => ({
  ticker,
  name,
  account_id: account.toLowerCase(),
  account,
  value_gbp: value,
  pct: value == null ? null : value / 10,
});

const GOLD = [
  position('SPGP.L', 'SIPP', 60),
  position('THX.L', 'ISA', 25, 'Thor Explorations'),
  position('B.N', 'ISA', 15),
  position('SGLN.L', 'ISA', null, 'iShares Physical Gold'),
];

function makePlan(overrides: Partial<RebalancePlan> = {}): RebalancePlan {
  return {
    policy: {
      targets: { equity: 80, gold: 15, other_commodities: 5 },
      tolerance_pct: 5,
    },
    total_value: 1000,
    classes: [
      {
        asset_class: 'equity',
        parent: null,
        label: 'Equity',
        current_value: 850,
        current_pct: 85,
        target_pct: 80,
        drift_pct: 5,
        in_band: true,
        holdings: [
          position('VWRL.L', 'ISA', 350),
          position('IWDA.L', 'SIPP', 500),
        ].sort((a, b) => (b.value_gbp ?? 0) - (a.value_gbp ?? 0)),
      },
      {
        asset_class: 'gold',
        parent: 'commodity',
        label: 'Gold',
        current_value: 100,
        current_pct: 10,
        target_pct: 15,
        drift_pct: -5,
        in_band: true,
        holdings: GOLD,
      },
      {
        asset_class: 'other_commodities',
        parent: 'commodity',
        label: 'Other commodities',
        current_value: 50,
        current_pct: 5,
        target_pct: 5,
        drift_pct: 0,
        in_band: true,
        holdings: [position('CMOD.L', 'ISA', 50)],
      },
    ],
    class_totals: [
      {
        asset_class: 'equity',
        label: 'Equity',
        current_value: 850,
        current_pct: 85,
        target_pct: 80,
        drift_pct: 5,
        holdings: [],
      },
      {
        asset_class: 'commodity',
        label: 'Commodity',
        current_value: 150,
        current_pct: 15,
        target_pct: 20,
        drift_pct: -5,
        holdings: [
          ...GOLD.slice(0, 1),
          position('CMOD.L', 'ISA', 50),
          ...GOLD.slice(1),
        ],
      },
    ],
    unclassified_value: 0,
    unclassified_pct: 0,
    unpriced_tickers: ['SGLN.L'],
    accounts: [],
    trades: [],
    unfunded_amount: 0,
    notes: [],
    ...overrides,
  };
}

function renderTable(plan: RebalancePlan = makePlan()) {
  render(
    <MemoryRouter>
      <DriftTable plan={plan} owner="alex" />
    </MemoryRouter>
  );
  return screen.getByRole('region', { name: 'Allocation drift' });
}

const toggleFor = (region: HTMLElement, label: string) =>
  within(region)
    .getByText(label, { selector: 'span' })
    .closest('button') as HTMLButtonElement;

describe('DriftTable positions', () => {
  it('expands a sub-class row to list its positions by value, then collapses it', () => {
    const region = renderTable();
    const toggle = toggleFor(region, 'Gold');
    expect(
      within(region).getByRole('button', {
        name: 'Gold: show or hide positions',
      })
    ).toBe(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.queryByRole('list', { name: 'Positions in Gold' })
    ).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const list = screen.getByRole('list', { name: 'Positions in Gold' });
    expect(list.closest('tr')).toHaveAttribute(
      'id',
      toggle.getAttribute('aria-controls')
    );
    const items = within(list).getAllByRole('listitem');
    // Each row links its ticker and then the account holding it.
    expect(
      items.map((li) => within(li).getAllByRole('link')[0].textContent)
    ).toEqual(['SPGP.L', 'THX.L', 'B.N', 'SGLN.L']);
    expect(items[0]).toHaveTextContent('SIPP');
    expect(items[0]).toHaveTextContent('£60.00');
    expect(items[0]).toHaveTextContent('6.00%');
    expect(items[1]).toHaveTextContent('Thor Explorations');
    expect(items[3]).toHaveTextContent('No price');
    expect(
      within(items[0]).getByRole('link', { name: 'SPGP.L' })
    ).toHaveAttribute('href', '/research/SPGP.L');
    expect(
      within(items[0]).getByRole('link', { name: 'SIPP' })
    ).toHaveAttribute('href', expect.stringMatching(/^\/accounts\?owner=/));

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.queryByRole('list', { name: 'Positions in Gold' })
    ).toBeNull();
  });

  it('shows a total row for a class targeted by sub-class, expandable to all its positions', () => {
    const region = renderTable();
    const totalRow = within(region)
      .getByText('Class total')
      .closest('tr') as HTMLElement;
    expect(totalRow).toHaveTextContent('Commodity');
    expect(totalRow).toHaveTextContent('£150.00');
    expect(totalRow).toHaveTextContent('15.00%');
    expect(totalRow).toHaveTextContent('20.00%');
    // Sub-class rows sit under the total with their own short label.
    expect(within(region).queryByText('Commodity › Gold')).toBeNull();
    // A class targeted as a whole is not repeated as a total row.
    expect(within(region).getAllByText('Class total')).toHaveLength(1);

    fireEvent.click(toggleFor(region, 'Commodity'));
    const list = screen.getByRole('list', { name: 'Positions in Commodity' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
  });

  it('expands rows independently', () => {
    const region = renderTable();
    fireEvent.click(toggleFor(region, 'Equity'));
    fireEvent.click(toggleFor(region, 'Gold'));
    expect(
      within(screen.getByRole('list', { name: 'Positions in Equity' }))
        .getAllByRole('link')
        .map((a) => a.textContent)
    ).toEqual(['IWDA.L', 'SIPP', 'VWRL.L', 'ISA']);
    fireEvent.click(toggleFor(region, 'Equity'));
    expect(
      screen.queryByRole('list', { name: 'Positions in Equity' })
    ).toBeNull();
    expect(
      screen.getByRole('list', { name: 'Positions in Gold' })
    ).toBeInTheDocument();
  });

  it('has no toggle for a row with no positions and keeps the parent in sub-class labels without totals', () => {
    const plan = makePlan({ class_totals: undefined });
    plan.classes[2] = { ...plan.classes[2], holdings: [] };
    const region = renderTable(plan);
    expect(within(region).getByText('Commodity › Gold')).toBeInTheDocument();
    const other = within(region)
      .getByText('Commodity › Other commodities')
      .closest('td') as HTMLElement;
    expect(within(other).queryByRole('button')).toBeNull();
    expect(within(region).queryByText('Class total')).toBeNull();
  });
  it('lists a holding in two accounts once, with each account and the combined total (#11480)', () => {
    const grouped: RebalancePosition = {
      ticker: 'IEFV.L',
      name: 'Europe Value',
      account_id: null,
      account: null,
      value_gbp: 450,
      pct: 45,
      accounts: [
        { account_id: 'sipp', account: 'SIPP', value_gbp: 300, pct: 30 },
        { account_id: 'isa', account: 'ISA', value_gbp: 150, pct: 15 },
      ],
    };
    const half: RebalancePosition = {
      ticker: 'HALF.L',
      name: null,
      account_id: null,
      account: null,
      value_gbp: 50,
      pct: 5,
      accounts: [
        { account_id: 'isa', account: 'ISA', value_gbp: 50, pct: 5 },
        { account_id: 'sipp', account: 'SIPP', value_gbp: null, pct: null },
      ],
    };
    const single: RebalancePosition = {
      ...position('VWRL.L', 'ISA', 350),
      accounts: [
        { account_id: 'isa', account: 'ISA', value_gbp: 350, pct: 35 },
      ],
    };
    const plan = makePlan();
    plan.classes[0] = {
      ...plan.classes[0],
      holdings: [grouped, single, half],
    };
    const region = renderTable(plan);
    fireEvent.click(toggleFor(region, 'Equity'));
    const list = screen.getByRole('list', { name: 'Positions in Equity' });
    // Account parts are nested lists, so keep only the list's own items.
    const top = within(list)
      .getAllByRole('listitem')
      .filter((li) => li.parentElement === list);
    expect(
      top.map((li) => within(li).getAllByRole('link')[0].textContent)
    ).toEqual([
      'IEFV.L',
      'VWRL.L',
      'HALF.L',
    ]);

    // One row for IEFV.L: the combined total, then each account's amount.
    expect(top[0]).toHaveTextContent('Total · £450.00 · 45.00%');
    const parts = within(top[0]).getByRole('list', {
      name: 'IEFV.L by account',
    });
    expect(
      within(parts)
        .getAllByRole('listitem')
        .map((li) => li.textContent)
    ).toEqual(['SIPP £300.00 · -', 'ISA £150.00 · -']);

    // A single-account holding keeps its account · value · % look.
    expect(top[1]).toHaveTextContent('ISA · £350.00 · 35.00%');
    expect(within(top[1]).queryByRole('list')).toBeNull();

    // Priced in one account and not the other: still totalled from the priced
    // part, and the unpriced account says so inside the row.
    expect(top[2]).toHaveTextContent('Total · £50.00 · 5.00%');
    const halfParts = within(top[2]).getByRole('list', {
      name: 'HALF.L by account',
    });
    expect(halfParts).toHaveTextContent('SIPP No price');
  });

  it('gives each table its own row ids when several render on one page', () => {
    render(
      <MemoryRouter>
        <DriftTable plan={makePlan()} owner="alex" title="A B" />
        <DriftTable plan={makePlan()} owner="alex" title="A_B" />
      </MemoryRouter>
    );
    const ids = screen
      .getAllByRole('button', { name: 'Gold: show or hide positions' })
      .map((button) => button.getAttribute('aria-controls'));
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });
});

describe('DaysHeld (#11862)', () => {
  it('shows days with a years/months hint and the definition as a tooltip', () => {
    render(<DaysHeld days={412} since="2025-04-01" />, { wrapper: MemoryRouter });
    const el = screen.getByText('412 days (1y 1m)');
    expect(el.getAttribute('title')).toMatch(/since 2025-04-01/);
    expect(el.getAttribute('title')).toMatch(/earliest buy/);
  });

  it('omits the hint under a month and singularises one day', () => {
    const { rerender } = render(<DaysHeld days={1} since="2026-01-01" />, { wrapper: MemoryRouter });
    expect(screen.getByText('1 day')).toBeInTheDocument();
    rerender(<DaysHeld days={29} since="2026-01-01" />);
    expect(screen.getByText('29 days')).toBeInTheDocument();
  });

  it('shows a dash with an explanatory tooltip when unknown', () => {
    render(<DaysHeld days={null} since={null} />, { wrapper: MemoryRouter });
    const dash = screen.getByText('-');
    expect(dash.getAttribute('title')).toMatch(/no dated purchase/);
  });

  it('appears per account and on the combined row of a position', () => {
    const plan = makePlan();
    plan.classes[1].holdings = [
      {
        ...position('IGLT.L', 'SIPP', 40),
        account_id: null,
        account: null,
        days_held: 412,
        held_since: '2025-04-01',
        accounts: [
          {
            account_id: 'sipp',
            account: 'SIPP',
            value_gbp: 30,
            pct: 3,
            days_held: 412,
            held_since: '2025-04-01',
          },
          {
            account_id: 'isa',
            account: 'ISA',
            value_gbp: 10,
            pct: 1,
            days_held: null,
            held_since: null,
          },
        ],
      },
    ];
    render(
      <MemoryRouter>
        <DriftTable plan={plan} owner="alex" />
      </MemoryRouter>
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Gold: show or hide positions' })
    );
    const parts = screen.getByRole('list', { name: 'IGLT.L by account' });
    expect(
      within(parts)
        .getAllByRole('listitem')
        .map((li) => li.textContent)
    ).toEqual(['SIPP £30.00 · 412 days (1y 1m)', 'ISA £10.00 · -']);
    expect(screen.getAllByText('412 days (1y 1m)')).toHaveLength(2);
  });
});

describe('DaysHeld mismatch (#11862)', () => {
  it('shows a dash when days is sent without a start date', () => {
    render(<DaysHeld days={5} since={null} />, { wrapper: MemoryRouter });
    expect(screen.getByText('-')).toBeInTheDocument();
  });
});

describe('drift summary line', () => {
  const row = (
    asset_class: string,
    label: string,
    drift_pct: number | null,
    in_band: boolean | null
  ) => ({
    asset_class,
    parent: null,
    label,
    current_value: 100,
    current_pct: 10,
    target_pct: 10,
    drift_pct,
    in_band,
  });
  const renderRows = (
    classes: (Omit<ReturnType<typeof row>, 'parent'> & {
      parent: string | null;
    })[],
    class_totals: RebalancePlan['class_totals'] = []
  ) =>
    render(
      <MemoryRouter>
        <DriftTable plan={makePlan({ classes, class_totals })} owner="demo" />
      </MemoryRouter>
    );

  it('says all classes are within tolerance when none are outside', () => {
    renderRows([row('a', 'Alpha', 4, true), row('b', 'Beta', null, null)]);
    expect(screen.getByTestId('drift-summary')).toHaveTextContent(
      'All classes are within ±5.00 pp tolerance.'
    );
  });

  it('names the single class outside tolerance', () => {
    renderRows([row('a', 'Alpha', 4, true), row('b', 'Beta', -7.5, false)]);
    expect(screen.getByTestId('drift-summary')).toHaveTextContent(
      '1 class outside ±5.00 pp tolerance. Largest gap: Beta -7.50 pp.'
    );
  });

  it('lists the three largest gaps by absolute drift when many are outside', () => {
    renderRows([
      row('a', 'Alpha', 6, false),
      row('b', 'Beta', -20, false),
      row('c', 'Gamma', 12, false),
      row('d', 'Delta', -9, false),
      row('e', 'Epsilon', 1, true),
    ]);
    expect(screen.getByTestId('drift-summary')).toHaveTextContent(
      '4 classes outside ±5.00 pp tolerance. Largest gaps: Beta -20.00 pp, Gamma +12.00 pp, Delta -9.00 pp.'
    );
  });

  // #11947: a "Class total" row has no band of its own, so however large its
  // gap the summary counts only the rows the table marks over or underweight.
  it('leaves "Class total" rows out of the count and the largest gaps', () => {
    const classes = [
      { ...row('gold', 'Gold', -8, false), parent: 'commodity' },
      { ...row('other', 'Other', 4, true), parent: 'commodity' },
    ];
    const total = {
      asset_class: 'commodity',
      label: 'Commodity',
      current_value: 200,
      current_pct: 20,
      target_pct: 60,
      drift_pct: -40,
      holdings: [],
    };
    render(
      <MemoryRouter>
        <DriftTable
          plan={makePlan({ classes, class_totals: [total] })}
          owner="demo"
        />
      </MemoryRouter>
    );
    expect(screen.getByText('Class total')).toBeInTheDocument();
    expect(screen.getByTestId('drift-summary')).toHaveTextContent(
      '1 class outside ±5.00 pp tolerance. Largest gap: Gold -8.00 pp.'
    );
  });

  // #11937: two sub-classes each inside the band add up to a total gap beyond it.
  it('says class totals are not checked when only a total gap exceeds tolerance', () => {
    const classes = [
      { ...row('gold', 'Gold', 4, true), parent: 'commodity' },
      { ...row('other', 'Other', 4, true), parent: 'commodity' },
    ];
    const total = {
      asset_class: 'commodity',
      label: 'Commodity',
      current_value: 200,
      current_pct: 28,
      target_pct: 20,
      drift_pct: 8,
      holdings: [],
    };
    renderRows(classes, [total]);
    expect(screen.getByText('Class total')).toBeInTheDocument();
    expect(screen.getByTestId('drift-summary')).toHaveTextContent(
      'Every class and sub-class target is within ±5.00 pp tolerance. Class totals are not checked against tolerance, even where the gap is larger: Commodity +8.00 pp.'
    );
  });

  it('ignores a class total the table does not show', () => {
    const total = {
      asset_class: 'commodity',
      label: 'Commodity',
      current_value: 200,
      current_pct: 28,
      target_pct: 20,
      drift_pct: 8,
      holdings: [],
    };
    renderRows([row('a', 'Alpha', 4, true)], [total]);
    expect(screen.getByTestId('drift-summary')).toHaveTextContent(
      'All classes are within ±5.00 pp tolerance.'
    );
  });

  it('does not count a split class\'s "no sub-class" row or rows with no figures', () => {
    renderRows([
      { ...row('bond', 'Bond', 9, false), parent: 'bond' },
      row('a', 'Alpha', null, false),
      row('b', 'Beta', 9, null),
      row('c', 'Gamma', 4, true),
    ]);
    expect(screen.getByTestId('drift-summary')).toHaveTextContent(
      'All classes are within ±5.00 pp tolerance.'
    );
  });
});

describe('DriftTable excluded negative values', () => {
  it('says how much overdrawn cash the total leaves out (#11963)', () => {
    renderTable(makePlan({ excluded_negative_value: -100 }));
    expect(screen.getByTestId('drift-excluded-negative')).toHaveTextContent(
      '-£100.00'
    );
  });

  it('adds no line when nothing is excluded', () => {
    renderTable(makePlan({ excluded_negative_value: 0 }));
    expect(screen.queryByTestId('drift-excluded-negative')).toBeNull();
  });
});

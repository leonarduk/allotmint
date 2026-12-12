import {
  act,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TransactionsPage } from '@/components/TransactionsPage';
import { AuthContext } from '@/AuthContext';
import { configContext, type ConfigContextValue } from '@/ConfigContext';
import type { ReactElement } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import surface from '@/styles/surface.module.css';

// The input-only variant renders a <Link> to /transactions, so every render
// needs a router context.
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: MemoryRouter });

const { download } = vi.hoisted(() => ({ download: vi.fn() }));
vi.mock('@/utils/downloadCsvText', () => ({ downloadCsvText: download }));

const {
  getTransactionsMock,
  getManualHoldingsMock,
  createManualHoldingMock,
} = vi.hoisted(() => ({
  getTransactionsMock: vi.fn(() =>
    Promise.resolve([
      {
        id: 'tx-1',
        owner: 'alex',
        account: 'isa',
        ticker: 'PFE',
        type: 'BUY',
        amount_minor: 10000,
        currency: 'GBP',
        // Portfolio Performance fixed-point: 5 units x 10^8 (#10203).
        shares: 500_000_000,
        date: '2024-01-01',
        reason: 'Initial',
      },
      {
        id: 'sam:sipp:1',
        owner: 'sam',
        account: 'sipp',
        ticker: 'MSFT',
        type: 'BUY',
        amount_minor: 20000,
        currency: 'GBP',
        units: 10,
        date: '2024-01-02',
        reason: 'Growth',
      },
    ])
  ),
  getManualHoldingsMock: vi.fn(() =>
    Promise.resolve({ owner: 'alex', accounts: [] })
  ),
  createManualHoldingMock: vi.fn(() => Promise.resolve({ status: 'saved' })),
}));
vi.mock('@/api', () => ({
  getTransactions: getTransactionsMock,
  getManualHoldings: getManualHoldingsMock,
  createManualHolding: createManualHoldingMock,
}));

describe('generated interest in the ledger (#11617)', () => {
  it('marks only the row this app generated, with its rate and period', async () => {
    getTransactionsMock.mockResolvedValueOnce([
      {
        id: 'alex:isa:0',
        owner: 'alex',
        account: 'isa',
        type: 'INTEREST',
        amount_minor: 349,
        currency: 'GBP',
        date: '2024-01-05',
        generated_interest: true,
        generated_interest_rate: 4.25,
        generated_interest_period: '2024-01',
      },
      {
        id: 'alex:isa:1',
        owner: 'alex',
        account: 'isa',
        type: 'INTEREST',
        amount_minor: 900,
        currency: 'GBP',
        date: '2024-01-06',
      },
    ] as never);
    render(<TransactionsPage owners={[]} />);

    const badge = await screen.findByText(/Generated · 4\.25% · 2024-01/);

    expect(badge).toHaveAttribute('title', expect.stringContaining('2024-01'));
    expect(screen.getAllByText(/Generated ·/)).toHaveLength(1);
  });
});

describe('one ledger: ticker filter, sort and export (#12198)', () => {
  const owners = [
    { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
    { owner: 'sam', full_name: 'Sam Example', accounts: ['sipp'] },
  ];

  it('filters by ticker without another request and exports only what is shown', async () => {
    const user = userEvent.setup();
    render(<TransactionsPage owners={owners} />);
    await screen.findByText('MSFT');
    const calls = getTransactionsMock.mock.calls.length;

    await user.type(screen.getByLabelText(/ticker/i), 'msft');

    expect(screen.queryByText('PFE')).not.toBeInTheDocument();
    expect(screen.getByText('MSFT')).toBeInTheDocument();
    expect(getTransactionsMock.mock.calls.length).toBe(calls);

    await user.click(screen.getByRole('button', { name: /export csv/i }));
    const csv = download.mock.calls.at(-1)?.[0] as string;
    expect(csv.split('\r\n')).toHaveLength(2);
    expect(csv).toContain('MSFT');
    expect(csv).not.toContain('PFE');
  });

  it('sorts by amount when the column heading is chosen', async () => {
    const user = userEvent.setup();
    render(<TransactionsPage owners={owners} />);
    await screen.findByText('MSFT');

    const firstTicker = () =>
      within(screen.getAllByRole('row')[1]).getAllByRole('link')[1].textContent;
    await user.click(screen.getByRole('button', { name: 'Amount' }));
    expect(firstTicker()).toBe('MSFT'); // 200.00, largest first
    await user.click(screen.getByRole('button', { name: /Amount/ }));
    expect(firstTicker()).toBe('PFE'); // 100.00, smallest first
  });
});

describe('TransactionsPage', () => {
  // The Account + Holdings Input form only renders when inputOnly is true
  // (#5089), so outside that mode these labels only match the filters.
  const getFilterOwner = () => screen.getAllByLabelText(/account holder/i)[0];
  const getFilterAccount = () => screen.getAllByLabelText(/account(?! holder)/i)[0];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('displays instrument ticker', async () => {
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
          { owner: 'sam', full_name: 'Sam Example', accounts: ['sipp'] },
        ]}
      />
    );
    expect(await screen.findByText('PFE')).toBeInTheDocument();
    expect(
      (await screen.findAllByText('Alex Example')).at(-1)
    ).toBeInTheDocument();
  });

  it('says what Income covers and which estimates it leaves out (#12019)', async () => {
    const dividend = { owner: 'alex', account: 'isa', type: 'DIVIDEND', date: '2026-01-02' };
    getTransactionsMock.mockResolvedValueOnce([
      { ...dividend, id: '1', amount_minor: 1000 },
      { ...dividend, id: '2', amount_minor: 400, attribution_only: true },
    ]);
    render(<TransactionsPage owners={[{ owner: 'alex', accounts: ['isa'] }]} />);

    const scope = await screen.findByTestId('transactions-income-scope');
    expect(scope).toHaveTextContent(
      "(dividends and interest; excludes 1 estimated dividend already counted in your broker's income transfers)"
    );
    expect(screen.getByTestId('transactions-summary')).toHaveTextContent('Income: £10.00');
  });

  it('has a heading, names each account by owner in the filter, scrolls the table and explains Income (#11693)', async () => {
    const { container } = render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'], account_labels: { isa: 'Example ISA' } },
          { owner: 'sam', full_name: 'Sam Example', accounts: ['sipp'], account_labels: { sipp: 'Example SIPP' } },
        ]}
      />
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Transactions' })).toBeInTheDocument();
    const option = await screen.findByRole('option', { name: 'Sam Example \u2013 Example SIPP' });
    expect(option).toHaveValue('sam/sipp');
    expect(screen.getByRole('option', { name: 'Alex Example \u2013 Example ISA' })).toHaveValue('alex/isa');
    expect(screen.queryByRole('option', { name: 'sipp' })).toBeNull();
    const table = container.querySelector('table') as HTMLElement;
    expect(table.parentElement).toHaveStyle({ overflowX: 'auto' });
    expect(screen.getByText(/^Income:/).closest('[title]')).toHaveAttribute(
      'title',
      expect.stringMatching(/interest/i)
    );
  });

  it('lists a shared account id once per owner and selects both (#12054)', async () => {
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['sipp'], account_labels: { sipp: 'Junior SIPP' } },
          { owner: 'sam', full_name: 'Sam Example', accounts: ['sipp'] },
        ]}
      />
    );
    await screen.findByRole('option', { name: 'Alex Example \u2013 Junior SIPP' });
    // An unnamed account shows its type label, and no option merges owners.
    expect(screen.getByRole('option', { name: 'Sam Example \u2013 SIPP' })).toHaveValue('sam/sipp');
    expect(screen.queryByRole('option', { name: /\// })).toBeNull();

    await userEvent.selectOptions(getFilterAccount(), 'sam/sipp');
    expect(getFilterOwner()).toHaveValue('sam');
    expect(getFilterAccount()).toHaveValue('sipp');
    expect(screen.queryByRole('option', { name: /Junior SIPP/ })).toBeNull();
    await waitFor(() =>
      expect(getTransactionsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ owner: 'sam', account: 'sipp' })
      )
    );
  });

  it('says a link with only an account spans all owners (#12054)', async () => {
    rtlRender(
      <MemoryRouter initialEntries={['/transactions?account=sipp']}>
        <TransactionsPage owners={[{ owner: 'sam', full_name: 'Sam Example', accounts: ['sipp'] }]} />
      </MemoryRouter>
    );
    expect(await screen.findByRole('option', { name: 'SIPP (all account holders)' })).toHaveValue('sipp');
    expect(getFilterAccount()).toHaveValue('sipp');
  });

  it('takes the owner and account filters from the URL and writes them back (#12032)', async () => {
    const ShowSearch = () => <div data-testid="search">{useLocation().search}</div>;
    rtlRender(
      <MemoryRouter initialEntries={['/transactions?owner=sam&account=sipp&view=x']}>
        <TransactionsPage
          owners={[
            { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
            { owner: 'sam', full_name: 'Sam Example', accounts: ['sipp'] },
          ]}
        />
        <ShowSearch />
      </MemoryRouter>
    );

    await waitFor(() =>
      expect(getTransactionsMock).toHaveBeenCalledWith(
        expect.objectContaining({ owner: 'sam', account: 'sipp' })
      )
    );
    expect(getFilterOwner()).toHaveValue('sam');
    expect(getFilterAccount()).toHaveValue('sipp');

    await userEvent.selectOptions(getFilterAccount(), '');
    expect(screen.getByTestId('search')).toHaveTextContent('?owner=sam&view=x');
    await userEvent.selectOptions(getFilterOwner(), '');
    expect(screen.getByTestId('search')).toHaveTextContent('?view=x');
  });

  it('offers a Retry that refetches transactions after a failed load (#7115)', async () => {
    getTransactionsMock.mockRejectedValueOnce(new Error('transactions down'));

    render(
      <TransactionsPage
        owners={[{ owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] }]}
      />
    );

    expect(await screen.findByText('transactions down')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('PFE')).toBeInTheDocument();
    expect(screen.queryByText('transactions down')).not.toBeInTheDocument();
    expect(getTransactionsMock).toHaveBeenCalledTimes(2);
  });

  it('links the ticker to its instrument research page', async () => {
    render(
      <TransactionsPage
        owners={[{ owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] }]}
      />
    );
    const link = await screen.findByRole('link', { name: 'PFE' });
    expect(link).toHaveAttribute('href', '/research/PFE');
  });

  it('shows a PP-imported row in real units (#10203)', async () => {
    render(
      <TransactionsPage
        owners={[{ owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] }]}
      />
    );
    await screen.findByText('PFE');
    const row = screen.getByText('PFE').closest('tr') as HTMLElement;
    expect(within(row).getByText('5')).toBeInTheDocument();
    expect(within(row).queryByText('500000000')).not.toBeInTheDocument();
  });

  it('lists the newest transaction first', async () => {
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
          { owner: 'sam', full_name: 'Sam Example', accounts: ['sipp'] },
        ]}
      />
    );
    const msft = await screen.findByText('MSFT');
    const pfe = screen.getByText('PFE');
    expect(
      msft.compareDocumentPosition(pfe) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('caveats the realised gain as Section 104 without same-day/30-day matching (#7921)', async () => {
    render(
      <TransactionsPage
        owners={[{ owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] }]}
      />
    );
    const caveat = await screen.findByTestId('realised-gain-caveat');
    expect(caveat).toHaveTextContent(/Section 104 average-cost pooling/);
    expect(caveat).toHaveTextContent(/30-day \(bed-and-breakfast\)/);
    expect(
      screen.getByRole('columnheader', { name: /^gain\/loss$/i })
    ).toHaveAttribute('title', caveat.textContent);
  });

  it('filters the list to sells with the Type filter', async () => {
    getTransactionsMock.mockResolvedValueOnce([
      {
        id: 'alex:isa:0',
        owner: 'alex',
        account: 'isa',
        ticker: 'PFE',
        type: 'BUY',
        date: '2024-01-01',
      },
      {
        id: 'alex:isa:1',
        owner: 'alex',
        account: 'isa',
        ticker: 'VOD',
        type: 'SELL',
        date: '2024-02-01',
      },
    ]);
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
        ]}
      />
    );
    await screen.findByText('PFE');
    fireEvent.change(screen.getByLabelText('Type:'), {
      target: { value: 'SELL' },
    });
    expect(screen.getByText('VOD')).toBeInTheDocument();
    expect(screen.queryByText('PFE')).not.toBeInTheDocument();
  });

  it('does not render the Account + Holdings Input form when inputOnly is false', async () => {
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
        ]}
      />
    );
    await screen.findByText('PFE');
    expect(
      screen.queryByText('Account + Holdings Input')
    ).not.toBeInTheDocument();
  });

  it('is view-only and sends each row to the Accounts page to edit (#12054)', async () => {
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
          { owner: 'sam', full_name: 'Sam Example', accounts: ['sipp'] },
        ]}
      />
    );
    const row = (await screen.findByText('MSFT')).closest('tr') as HTMLElement;
    expect(within(row).getByRole('link', { name: 'Edit in Accounts' })).toHaveAttribute(
      'href',
      '/accounts?owner=sam&account=sipp&tx=sam%3Asipp%3A1'
    );
    expect(screen.queryByRole('button', { name: /add|edit|delete|apply/i })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByLabelText('Reason')).toBeNull();
    const note = screen.getByTestId('ledger-read-only');
    expect(within(note).getByRole('link')).toHaveAttribute('href', '/accounts');
  });

  it('points the page link at the filtered account (#12054)', async () => {
    rtlRender(
      <MemoryRouter initialEntries={['/transactions?owner=sam&account=sipp']}>
        <TransactionsPage owners={[{ owner: 'sam', full_name: 'Sam Example', accounts: ['sipp'] }]} />
      </MemoryRouter>
    );
    const note = await screen.findByTestId('ledger-read-only');
    expect(within(note).getByRole('link')).toHaveAttribute('href', '/accounts?owner=sam&account=sipp');
  });

  it('offers no Accounts link when that page is disabled', async () => {
    render(
      <configContext.Provider value={{ tabs: {}, disabledTabs: ['accounts'] } as unknown as ConfigContextValue}>
        <TransactionsPage owners={[{ owner: 'alex', accounts: ['isa'] }]} />
      </configContext.Provider>
    );
    await screen.findByText('PFE');
    expect(screen.queryByRole('link', { name: 'Edit in Accounts' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Actions' })).toBeNull();
  });

  it('uses the input-only variant without loading transactions', async () => {
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
        ]}
        inputOnly
      />
    );

    expect(
      await screen.findByText('Account + Holdings Input')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Transactions' })).toHaveAttribute(
      'href',
      '/transactions'
    );
    expect(getTransactionsMock).not.toHaveBeenCalled();
  });

  it('prefills the set-holding form from the cost-basis checklist link (#7825)', async () => {
    const user = userEvent.setup();
    rtlRender(
      <MemoryRouter
        initialEntries={['/input?owner=alex&account=isa&ticker=vusa.l&units=12']}
      >
        <TransactionsPage
          owners={[
            { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
          ]}
          inputOnly
        />
      </MemoryRouter>
    );

    await screen.findByText('Account + Holdings Input');
    expect(screen.getByTestId('cost-basis-hint')).toHaveTextContent('VUSA.L');
    expect(screen.getByLabelText('Account')).toHaveValue('isa');
    expect(screen.getByLabelText(/^Ticker$/i)).toHaveValue('VUSA.L');
    expect(screen.getByLabelText('Units')).toHaveValue('12');

    await user.type(screen.getByLabelText('Price (GBP)'), '55.5');
    await user.click(screen.getByRole('button', { name: 'Save holding' }));

    await waitFor(() => {
      expect(createManualHoldingMock).toHaveBeenCalledWith({
        owner: 'alex',
        account: 'isa',
        ticker: 'VUSA.L',
        units: 12,
        price_gbp: 55.5,
      });
    });
  });

  it('never books a value-only save as the checklist holding cost (#7825)', async () => {
    const user = userEvent.setup();
    rtlRender(
      <MemoryRouter
        initialEntries={[
          '/input?owner=alex&account=isa&ticker=vusa.l&units=12',
        ]}
      >
        <TransactionsPage
          owners={[
            { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
          ]}
          inputOnly
        />
      </MemoryRouter>
    );

    await screen.findByText('Account + Holdings Input');
    // Value would record today's price as a real cost, so it is off here.
    expect(screen.getByLabelText('Value (GBP)')).toBeDisabled();

    // Units alone (no price paid) must not save either.
    await user.click(screen.getByRole('button', { name: 'Save holding' }));
    expect(
      await screen.findByText(/enter units and the price you paid per unit/i)
    ).toBeInTheDocument();
    expect(createManualHoldingMock).not.toHaveBeenCalled();

    // Switching to another ticker leaves cost-basis mode: Value works again.
    const ticker = screen.getByLabelText(/^Ticker$/i);
    await user.clear(ticker);
    await user.type(ticker, 'PFE');
    expect(screen.getByLabelText('Value (GBP)')).toBeEnabled();
    expect(screen.queryByTestId('cost-basis-hint')).not.toBeInTheDocument();
  });

  it('ignores a value typed away from the checklist ticker once back on it (#7825)', async () => {
    const user = userEvent.setup();
    rtlRender(
      <MemoryRouter
        initialEntries={[
          '/input?owner=alex&account=isa&ticker=vusa.l&units=12.5',
        ]}
      >
        <TransactionsPage
          owners={[
            { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
          ]}
          inputOnly
        />
      </MemoryRouter>
    );

    await screen.findByText('Account + Holdings Input');
    const ticker = screen.getByLabelText(/^Ticker$/i);
    // Away: Value is enabled and gets a figure.
    await user.clear(ticker);
    await user.type(ticker, 'PFE');
    await user.type(screen.getByLabelText('Value (GBP)'), '999');
    // Back (typed lowercase; the field uppercases): cost-basis mode again.
    await user.clear(ticker);
    await user.type(ticker, 'vusa.l');
    expect(screen.getByTestId('cost-basis-hint')).toBeInTheDocument();
    expect(screen.getByLabelText('Value (GBP)')).toBeDisabled();
    expect(screen.getByLabelText('Value (GBP)')).toHaveValue('');

    // Value-only still refuses; with a price it books units + price, never value.
    await user.click(screen.getByRole('button', { name: 'Save holding' }));
    expect(
      await screen.findByText(/enter units and the price you paid per unit/i)
    ).toBeInTheDocument();
    expect(createManualHoldingMock).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText('Price (GBP)'), '40');
    await user.click(screen.getByRole('button', { name: 'Save holding' }));
    await waitFor(() => {
      expect(createManualHoldingMock).toHaveBeenCalledWith({
        owner: 'alex',
        account: 'isa',
        ticker: 'VUSA.L',
        units: 12.5,
        price_gbp: 40,
      });
    });
  });

  it('shows no cost-basis hint without a ticker param', async () => {
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
        ]}
        inputOnly
      />
    );

    await screen.findByText('Account + Holdings Input');
    expect(screen.queryByTestId('cost-basis-hint')).not.toBeInTheDocument();
  });

  it('shows a targeted validation message when only one units field is provided', async () => {
    const user = userEvent.setup();
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
        ]}
        inputOnly
      />
    );

    await screen.findByText('Account + Holdings Input');
    await user.type(screen.getByLabelText('Account'), 'ISA');
    await user.type(screen.getByLabelText(/^Ticker$/i), 'VUSA.L');
    await user.type(screen.getByLabelText('Units'), '2');
    await user.click(screen.getByRole('button', { name: 'Save holding' }));

    expect(
      screen.getByText('Provide both Units and Price (GBP).')
    ).toBeInTheDocument();
    expect(createManualHoldingMock).not.toHaveBeenCalled();
  });

  it('saves using Value when Value, Units, and Price are all provided', async () => {
    const user = userEvent.setup();
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
        ]}
        inputOnly
      />
    );

    await screen.findByText('Account + Holdings Input');
    await user.type(screen.getByLabelText('Account'), 'ISA');
    await user.type(screen.getByLabelText(/^Ticker$/i), 'VUSA.L');
    await user.type(screen.getByLabelText('Value (GBP)'), '500');
    await user.type(screen.getByLabelText('Units'), '5');
    await user.type(screen.getByLabelText('Price (GBP)'), '100');
    await user.click(screen.getByRole('button', { name: 'Save holding' }));

    await waitFor(() => {
      expect(createManualHoldingMock).toHaveBeenCalledWith(
        expect.objectContaining({ value_gbp: 500 })
      );
    });
    expect(createManualHoldingMock.mock.calls[0][0]).not.toHaveProperty(
      'units'
    );
    expect(createManualHoldingMock.mock.calls[0][0]).not.toHaveProperty(
      'price_gbp'
    );
    expect(screen.getByText('Holding saved.')).toBeInTheDocument();
  });

  // Issue #8155: the input card must use the theme-aware surface tokens, not
  // the light-only slate classes that were unreadable in dark mode (#8151).
  it('styles the input-only card with the theme-aware surface classes', async () => {
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
        ]}
        inputOnly
      />
    );

    const title = await screen.findByRole('heading', {
      name: 'Account + Holdings Input',
    });
    const card = title.closest('section');
    expect(card).toHaveClass(surface.surfaceCard);
    expect(title).toHaveClass(surface.surfaceCardTitle);
    const intro = screen
      .getByRole('link', { name: 'Transactions' })
      .closest('p');
    expect(intro).toHaveClass(surface.surfaceMuted);
    expect(card?.outerHTML).not.toMatch(/bg-slate-50|text-slate-[567]00/);
    // #8168: no light-only palette classes anywhere in the card (the fixed
    // bg-slate-900/text-white save button is readable in both themes), and the
    // field labels carry no colour class so they inherit the theme text colour.
    expect(card?.outerHTML).not.toMatch(
      /\b(?:bg-(?:slate|gray)-(?:50|100|200)|text-(?:slate|gray)-[5-9]00|(?:border|divide)-(?:slate|gray)-[1-3]00)\b/
    );
    const labels = Array.from(card?.querySelectorAll('label') ?? []);
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      expect(label.className).not.toMatch(/\btext-(?:slate|gray|white|black)/);
    }
  });

  it('links manual accounts to the owner they were loaded for', async () => {
    getManualHoldingsMock.mockResolvedValueOnce({
      owner: 'alex',
      accounts: [{ account_type: 'isa', currency: 'GBP', holding_count: 1 }],
    } as never);
    // A later owner's accounts never arrive, so alex's stay listed.
    getManualHoldingsMock.mockReturnValue(new Promise(() => {}) as never);
    render(
              <TransactionsPage
          owners={[{ owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] }]}
          inputOnly
        />
    );
    const link = await screen.findByRole('link', { name: 'ISA' });
    expect(link).toHaveAttribute('href', '/accounts?owner=alex&account=isa');
    fireEvent.change(screen.getByLabelText('Account holder'), { target: { value: 'sam' } });
    expect(link).toHaveAttribute('href', '/accounts?owner=alex&account=isa');
  });

  it("ignores an earlier owner's accounts that arrive late", async () => {
    const holdings = (owner: string, account_type: string) => ({
      owner,
      accounts: [{ account_type, currency: 'GBP', holding_count: 1 }],
    });
    let finishAlex: (value: unknown) => void = () => {};
    getManualHoldingsMock.mockReturnValueOnce(
      new Promise((resolve) => {
        finishAlex = resolve;
      }) as never
    );
    getManualHoldingsMock.mockResolvedValue(holdings('sam', 'sipp') as never);
    render(
      <TransactionsPage
        owners={[{ owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] }]}
        inputOnly
      />
    );
    await waitFor(() => expect(getManualHoldingsMock).toHaveBeenCalledWith('alex'));
    fireEvent.change(screen.getByLabelText('Account holder'), { target: { value: 'sam' } });
    await screen.findByRole('link', { name: 'SIPP' });
    await act(async () => finishAlex(holdings('alex', 'isa')));
    expect(screen.getByRole('link', { name: 'SIPP' })).toHaveAttribute(
      'href',
      '/accounts?owner=sam&account=sipp'
    );
    expect(screen.queryByRole('link', { name: 'ISA' })).toBeNull();
  });

  it("defaults the manual owner input to the logged-in user's owner", async () => {
    render(
      <AuthContext.Provider
        value={{ user: { email: 'sam@example.com' }, setUser: vi.fn() }}
      >
        <TransactionsPage
          owners={[
            {
              owner: 'alex',
              full_name: 'Alex Example',
              accounts: ['isa'],
              email: 'alex@example.com',
            },
            {
              owner: 'sam',
              full_name: 'Sam Example',
              accounts: ['sipp'],
              email: 'sam@example.com',
            },
          ]}
          inputOnly
        />
      </AuthContext.Provider>
    );

    await screen.findByText('Account + Holdings Input');
    const manualOwnerInput = screen.getByLabelText('Account holder') as HTMLInputElement;
    await waitFor(() => expect(manualOwnerInput.value).toBe('sam'));
  });

  it('falls back to the first owner for the manual owner input when there is no logged-in user', async () => {
    render(
      <TransactionsPage
        owners={[
          {
            owner: 'alex',
            full_name: 'Alex Example',
            accounts: ['isa'],
            email: 'alex@example.com',
          },
          {
            owner: 'sam',
            full_name: 'Sam Example',
            accounts: ['sipp'],
            email: 'sam@example.com',
          },
        ]}
        inputOnly
      />
    );

    await screen.findByText('Account + Holdings Input');
    const manualOwnerInput = screen.getByLabelText('Account holder') as HTMLInputElement;
    await waitFor(() => expect(manualOwnerInput.value).toBe('alex'));
  });

  // Issue #7411: mutating controls must disable themselves for a
  // demo-scoped session so a visitor isn't shown a control that will 403.
  describe('demoReadOnly (issue #7411)', () => {
    const demoAuthValue = {
      user: null,
      setUser: vi.fn(),
      logout: null,
      setLogout: vi.fn(),
      demoReadOnly: true,
      setDemoReadOnly: vi.fn(),
    };

    it('disables the manual "Save holding" button', async () => {
      render(
        <AuthContext.Provider value={demoAuthValue}>
          <TransactionsPage
            owners={[
              { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
            ]}
            inputOnly
          />
        </AuthContext.Provider>
      );

      await screen.findByText('Account + Holdings Input');
      expect(
        screen.getByRole('button', { name: /save holding/i })
      ).toBeDisabled();
    });
  });
});

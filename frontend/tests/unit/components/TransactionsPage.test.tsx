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
import type { ReactElement } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import surface from '@/styles/surface.module.css';

// The input-only variant renders a <Link> to /transactions, so every render
// needs a router context.
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: MemoryRouter });

const {
  getTransactionsMock,
  createTransactionMock,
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
  createTransactionMock: vi.fn(() => Promise.resolve({})),
  getManualHoldingsMock: vi.fn(() =>
    Promise.resolve({ owner: 'alex', accounts: [] })
  ),
  createManualHoldingMock: vi.fn(() => Promise.resolve({ status: 'saved' })),
}));
const getDecisionJournalMock = vi.hoisted(() =>
  vi.fn(() =>
    Promise.resolve({ settings: { threshold_gbp: 1000 }, entries: [], unlogged: [] })
  )
);

vi.mock('@/api', () => ({
  getTransactions: getTransactionsMock,
  createTransaction: createTransactionMock,
  getManualHoldings: getManualHoldingsMock,
  createManualHolding: createManualHoldingMock,
  updateTransaction: vi.fn(() => Promise.resolve({})),
  deleteTransaction: vi.fn(() => Promise.resolve({})),
  getDecisionJournal: getDecisionJournalMock,
  createDecisionDraft: vi.fn(),
  confirmDecision: vi.fn(),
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

describe('TransactionsPage', () => {
  const getEditButtonForTicker = (ticker: string): HTMLButtonElement => {
    const tickerCell = screen.getByText(ticker);
    const row = tickerCell.closest('tr');
    if (!row) {
      throw new Error(`Could not find table row for ticker ${ticker}`);
    }
    return within(row).getByRole('button', { name: 'Edit' });
  };

  // The Account + Holdings Input form only renders when inputOnly is true
  // (#5089), so outside that mode these labels only match the filters/editor.
  const getFilterOwner = () => screen.getAllByLabelText(/owner/i)[0];
  const getFilterAccount = () => screen.getAllByLabelText(/account/i)[0];
  const getEditorTicker = () => screen.getAllByLabelText('Ticker')[0];
  const getEditorPrice = () => screen.getAllByLabelText('Price (GBP)')[0];
  const getEditorUnits = () => screen.getAllByLabelText('Units')[0];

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

  it('has an h1, names accounts in the filter, scrolls the table and explains Income (#11693)', async () => {
    const { container } = render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'], account_labels: { isa: 'Example ISA' } },
          { owner: 'sam', full_name: 'Sam Example', accounts: ['sipp'], account_labels: { sipp: 'Example SIPP' } },
        ]}
      />
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Transactions' })).toBeInTheDocument();
    const option = await screen.findByRole('option', { name: 'Example SIPP' });
    expect(option).toHaveValue('sipp');
    expect(screen.getByRole('option', { name: 'Example ISA' })).toHaveValue('isa');
    expect(screen.queryByRole('option', { name: 'sipp' })).toBeNull();
    const table = container.querySelector('table') as HTMLElement;
    expect(table.parentElement).toHaveStyle({ overflowX: 'auto' });
    expect(screen.getByText(/^Income:/).closest('[title]')).toHaveAttribute(
      'title',
      expect.stringMatching(/interest/i)
    );
  });

  it('labels a shared account id with every owner\'s name for it (#11984)', async () => {
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['sipp'], account_labels: { sipp: 'Junior SIPP' } },
          { owner: 'sam', full_name: 'Sam Example', accounts: ['sipp'], account_labels: { sipp: 'Example SIPP' } },
        ]}
      />
    );
    const option = await screen.findByRole('option', { name: 'Junior SIPP / Example SIPP' });
    expect(option).toHaveValue('sipp');
    expect(screen.queryByRole('option', { name: 'Junior SIPP' })).toBeNull();

    // A chosen owner still sees only their own name, and filters by the id.
    await userEvent.selectOptions(getFilterOwner(), 'sam');
    await userEvent.selectOptions(getFilterAccount(), screen.getByRole('option', { name: 'Example SIPP' }));
    expect(screen.queryByRole('option', { name: /Junior SIPP/ })).toBeNull();
    await waitFor(() =>
      expect(getTransactionsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ owner: 'sam', account: 'sipp' })
      )
    );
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

  it('shows a PP-imported row in real units, in the table and the editor (#10203)', async () => {
    render(
      <TransactionsPage
        owners={[{ owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] }]}
      />
    );
    await screen.findByText('PFE');
    const row = screen.getByText('PFE').closest('tr') as HTMLElement;
    expect(within(row).getByText('5')).toBeInTheDocument();
    expect(within(row).queryByText('500000000')).not.toBeInTheDocument();

    fireEvent.click(getEditButtonForTicker('PFE'));
    expect(getEditorUnits()).toHaveValue(5);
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
    // Filter selectors label as "Type:"; the editor's field is plain "Type".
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

  it('locks owner and account filters while editing', async () => {
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
        ]}
      />
    );

    await screen.findByText('PFE');
    fireEvent.click(getEditButtonForTicker('PFE'));

    expect(getFilterOwner()).toBeDisabled();
    expect(getFilterAccount()).toBeDisabled();
    expect(
      screen.getByText(
        /owner and account filters are locked until you save or cancel/i
      )
    ).toBeInTheDocument();
  });

  it('rejects owner select interaction while editing (owner value stays unchanged)', async () => {
    const user = userEvent.setup();
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
          { owner: 'sam', full_name: 'Sam Example', accounts: ['sipp'] },
        ]}
      />
    );

    await screen.findByText('MSFT');
    const ownerFilter = getFilterOwner();
    const accountFilter = getFilterAccount();
    expect(ownerFilter).toHaveValue('');
    expect(accountFilter).toHaveValue('');

    await user.click(getEditButtonForTicker('PFE'));

    expect(ownerFilter).toHaveValue('alex');
    expect(accountFilter).toHaveValue('isa');
    expect(ownerFilter).toBeDisabled();
    expect(accountFilter).toBeDisabled();

    await user.selectOptions(ownerFilter, 'sam');
    expect(ownerFilter).toHaveValue('alex');
  });

  it('syncs filter owner/account when editing and reflects it in the editor context', async () => {
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
          { owner: 'sam', full_name: 'Sam Example', accounts: ['sipp'] },
        ]}
      />
    );

    await screen.findByText('MSFT');
    const ownerFilter = getFilterOwner();
    const accountFilter = getFilterAccount();

    expect(ownerFilter).toHaveValue('');
    expect(accountFilter).toHaveValue('');

    fireEvent.click(getEditButtonForTicker('MSFT'));

    expect(ownerFilter).toHaveValue('sam');
    expect(accountFilter).toHaveValue('sipp');
    expect(screen.getByText('sam / sipp')).toBeInTheDocument();
  });

  it('re-enables owner and account filters after canceling edit', async () => {
    const user = userEvent.setup();
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
          { owner: 'sam', full_name: 'Sam Example', accounts: ['sipp'] },
        ]}
      />
    );

    await screen.findByText('MSFT');
    const ownerFilter = getFilterOwner();
    const accountFilter = getFilterAccount();

    await user.click(getEditButtonForTicker('MSFT'));
    expect(ownerFilter).toBeDisabled();
    expect(accountFilter).toBeDisabled();
    expect(
      screen.getByText(
        /owner and account filters are locked until you save or cancel/i
      )
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(ownerFilter).not.toBeDisabled();
    expect(accountFilter).not.toBeDisabled();
    expect(
      screen.queryByText(
        /owner and account filters are locked until you save or cancel/i
      )
    ).not.toBeInTheDocument();
  });

  it('submits a SELL when Sell is chosen in the editor', async () => {
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
        ]}
      />
    );
    await screen.findByText('PFE');

    const [ownerFilter, accountFilter] = screen.getAllByRole('combobox');
    fireEvent.change(ownerFilter, { target: { value: 'alex' } });
    fireEvent.change(accountFilter, { target: { value: 'isa' } });
    fireEvent.change(screen.getByLabelText('Type'), {
      target: { value: 'SELL' },
    });
    fireEvent.change(screen.getByLabelText('Date'), {
      target: { value: '2024-03-01' },
    });
    fireEvent.change(getEditorTicker(), { target: { value: 'PFE' } });
    fireEvent.change(getEditorPrice(), { target: { value: '12' } });
    fireEvent.change(getEditorUnits(), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Reason'), {
      target: { value: 'take profit' },
    });

    fireEvent.submit(
      screen.getByRole('button', { name: 'Add transaction' }).closest('form')!
    );

    await waitFor(() => {
      expect(createTransactionMock).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: 'alex',
          account: 'isa',
          ticker: 'PFE',
          type: 'SELL',
          units: 2,
        })
      );
    });
  });

  it('offers to log a created trade above the journal threshold (#10488)', async () => {
    // Synthetic saved row, as POST /transactions returns it.
    createTransactionMock.mockResolvedValueOnce({
      id: 'alex:isa:9',
      owner: 'alex',
      account: 'isa',
      date: '2024-03-01',
      type: 'SELL',
      ticker: 'PFE',
      units: 2,
      price_gbp: 600,
    } as never);
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
        ]}
      />
    );
    await screen.findByText('PFE');
    const [ownerFilter, accountFilter] = screen.getAllByRole('combobox');
    fireEvent.change(ownerFilter, { target: { value: 'alex' } });
    fireEvent.change(accountFilter, { target: { value: 'isa' } });
    fireEvent.change(screen.getByLabelText('Type'), {
      target: { value: 'SELL' },
    });
    fireEvent.change(screen.getByLabelText('Date'), {
      target: { value: '2024-03-01' },
    });
    fireEvent.change(getEditorTicker(), { target: { value: 'PFE' } });
    fireEvent.change(getEditorPrice(), { target: { value: '600' } });
    fireEvent.change(getEditorUnits(), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Reason'), {
      target: { value: 'take profit' },
    });
    fireEvent.submit(
      screen.getByRole('button', { name: 'Add transaction' }).closest('form')!
    );

    const prompt = await screen.findByRole('region', {
      name: 'Log trade decisions',
    });
    expect(getDecisionJournalMock).toHaveBeenCalledWith('alex');
    expect(
      within(prompt).getByText('SELL £1,200 of PFE on 2024-03-01')
    ).toBeInTheDocument();
    fireEvent.click(within(prompt).getByRole('button', { name: 'Dismiss' }));
    expect(
      screen.queryByRole('region', { name: 'Log trade decisions' })
    ).not.toBeInTheDocument();
  });

  it('guards validation when submitting without filter owner/account context', async () => {
    render(
      <TransactionsPage
        owners={[
          { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
        ]}
      />
    );
    await screen.findByText('PFE');

    fireEvent.change(screen.getByLabelText('Date'), {
      target: { value: '2024-03-01' },
    });
    fireEvent.change(getEditorTicker(), {
      target: { value: 'VUSA' },
    });
    fireEvent.change(getEditorPrice(), {
      target: { value: '10' },
    });
    fireEvent.change(getEditorUnits(), {
      target: { value: '2' },
    });
    fireEvent.change(screen.getByLabelText('Reason'), {
      target: { value: 'test reason' },
    });

    fireEvent.submit(
      screen.getByRole('button', { name: 'Add transaction' }).closest('form')!
    );

    await waitFor(() => {
      expect(
        screen.getByText(
          'Select an owner and account in the filters before saving.'
        )
      ).toBeInTheDocument();
    });
    expect(createTransactionMock).not.toHaveBeenCalled();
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
    expect(
      screen.queryByRole('button', { name: 'Add transaction' })
    ).not.toBeInTheDocument();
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
    fireEvent.change(screen.getByLabelText('Owner'), { target: { value: 'sam' } });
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
    fireEvent.change(screen.getByLabelText('Owner'), { target: { value: 'sam' } });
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
    const manualOwnerInput = screen.getByLabelText('Owner') as HTMLInputElement;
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
    const manualOwnerInput = screen.getByLabelText('Owner') as HTMLInputElement;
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

    it('disables the transaction editor submit and the bulk actions', async () => {
      render(
        <AuthContext.Provider value={demoAuthValue}>
          <TransactionsPage
            owners={[
              { owner: 'alex', full_name: 'Alex Example', accounts: ['isa'] },
            ]}
          />
        </AuthContext.Provider>
      );

      await screen.findByText('PFE');
      expect(
        screen.getByRole('button', { name: /add transaction/i })
      ).toBeDisabled();
      expect(
        screen.getByRole('button', { name: /apply to selected/i })
      ).toBeDisabled();
      expect(
        screen.getByRole('button', { name: /delete selected/i })
      ).toBeDisabled();
      expect(getEditButtonForTicker('PFE')).toBeDisabled();
      const row = screen.getByText('PFE').closest('tr');
      if (!row) throw new Error('row not found');
      expect(
        within(row).getByRole('button', { name: 'Delete' })
      ).toBeDisabled();
    });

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

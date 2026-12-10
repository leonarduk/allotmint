import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getOwners: vi.fn(),
  getTransactionsWithCompliance: vi.fn(),
  complianceForOwner: vi.fn(),
  requestApproval: vi.fn(),
  getUserConfig: vi.fn(),
  getApprovals: vi.fn(),
  updateUserConfig: vi.fn(),
  addApproval: vi.fn(),
  removeApproval: vi.fn(),
}));

vi.mock('@/api', () => ({ API_BASE: '', ...api }));
// setupTests stubs useNavigate; picking an owner here navigates for real.
vi.mock('react-router-dom', () => vi.importActual('react-router-dom'));

import TradingCompliance, {
  type TradingComplianceTab,
} from '@/pages/TradingCompliance';
import { configContext, type ConfigContextValue } from '@/ConfigContext';
import { legacyRedirectPath } from '@/pageManifest';
import { useContext, type ReactNode } from 'react';

function Url() {
  const { pathname, search } = useLocation();
  return <output data-testid="url">{pathname + search}</output>;
}

// The default config has trade-compliance off, so both tabs are switched on
// before the ones under test are disabled.
function DisabledTabs({
  off,
  children,
}: {
  off: string[];
  children: ReactNode;
}) {
  const base = useContext(configContext);
  const value: ConfigContextValue = {
    ...base,
    tabs: { ...base.tabs, settings: true, 'trade-compliance': true },
    disabledTabs: off,
  };
  return (
    <configContext.Provider value={value}>{children}</configContext.Provider>
  );
}

function renderPage(
  tab: TradingComplianceTab,
  url: string,
  off: string[] = []
) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <DisabledTabs off={off}>
        <Routes>
          <Route
            path="/trade-compliance/:owner?"
            element={<TradingCompliance tab={tab} />}
          />
          <Route
            path="/trading-rules"
            element={<TradingCompliance tab={tab} />}
          />
        </Routes>
        <Url />
      </DisabledTabs>
    </MemoryRouter>
  );
}

describe('Trading compliance page (#12004)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getOwners.mockResolvedValue([
      { owner: 'alice', accounts: [] },
      { owner: 'bob', accounts: [] },
    ]);
    api.getTransactionsWithCompliance.mockResolvedValue({ transactions: [] });
    api.complianceForOwner.mockResolvedValue({
      warnings: [],
      hold_countdowns: {},
    });
    api.getUserConfig.mockResolvedValue({});
    api.getApprovals.mockResolvedValue({ approvals: [] });
  });

  it('opens the Rules tab on the owner named in the URL', async () => {
    renderPage('rules', '/trading-rules?owner=bob');

    await waitFor(() => expect(api.getUserConfig).toHaveBeenCalledWith('bob'));
    expect(screen.getByRole('link', { name: 'Rules' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(await screen.findByRole('combobox')).toHaveValue('bob');
    // Moving to Checks keeps the owner.
    expect(screen.getByRole('link', { name: 'Checks' })).toHaveAttribute(
      'href',
      '/trade-compliance/bob'
    );
    expect(api.getTransactionsWithCompliance).not.toHaveBeenCalled();
  });

  it('carries the owner picked on Rules into the URL and the Checks link', async () => {
    renderPage('rules', '/trading-rules');

    fireEvent.change(await screen.findByRole('combobox'), {
      target: { value: 'bob' },
    });

    expect(screen.getByTestId('url')).toHaveTextContent(
      '/trading-rules?owner=bob'
    );
    expect(screen.getByRole('link', { name: 'Checks' })).toHaveAttribute(
      'href',
      '/trade-compliance/bob'
    );
    await waitFor(() => expect(api.getUserConfig).toHaveBeenCalledWith('bob'));
    expect(api.updateUserConfig).not.toHaveBeenCalled();
  });

  it('links Rules for the owner picked on Checks', async () => {
    renderPage('checks', '/trade-compliance');

    fireEvent.change(await screen.findByRole('combobox'), {
      target: { value: 'bob' },
    });

    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Rules' })).toHaveAttribute(
        'href',
        '/trading-rules?owner=bob'
      )
    );
  });

  it('keeps the default owner across tabs when the URL names none', async () => {
    renderPage('checks', '/trade-compliance');

    await waitFor(() =>
      expect(api.complianceForOwner).toHaveBeenCalledWith('alice')
    );
    expect(screen.getByRole('link', { name: 'Rules' })).toHaveAttribute(
      'href',
      '/trading-rules?owner=alice'
    );
  });

  it('still lists the warnings when the checked trades fail to load', async () => {
    api.getTransactionsWithCompliance.mockRejectedValue(
      new Error('trades unavailable')
    );
    api.complianceForOwner.mockResolvedValue({
      warnings: ['Sold AAA without approval'],
      hold_countdowns: {},
    });
    renderPage('checks', '/trade-compliance/alice');

    expect(await screen.findByText('trades unavailable')).toBeInTheDocument();
    expect(
      await screen.findByText('Sold AAA without approval')
    ).toBeInTheDocument();
  });

  it.each([
    ['checks', '/trade-compliance', 'settings'],
    ['rules', '/trading-rules', 'trade-compliance'],
  ] as const)(
    'on %s shows no link to a disabled tab',
    async (tab, url, off) => {
      renderPage(tab, url, [off]);

      await screen.findByRole('combobox');
      expect(
        screen.queryByRole('navigation', { name: 'Trading compliance views' })
      ).not.toBeInTheDocument();
    }
  );

  it.each([
    ['/compliance', '/trade-compliance'],
    ['/compliance/alice', '/trade-compliance/alice'],
  ])('sends the old %s URL to the Checks tab', (from, to) => {
    expect(legacyRedirectPath(from)).toBe(to);
  });
});

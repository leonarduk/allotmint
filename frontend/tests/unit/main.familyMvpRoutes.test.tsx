import { render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

function AppShellPath() {
  const location = useLocation();
  return <div data-testid="app-shell-path">{location.pathname}</div>;
}

async function renderRootAt(path: string) {
  document.body.innerHTML = '<div id="root"></div>';
  const { Root } = await import('@/main');
  const { AuthProvider } = await import('@/AuthContext');
  const { UserProvider } = await import('@/UserContext');

  return render(
    <AuthProvider>
      <UserProvider>
        <MemoryRouter initialEntries={[path]}>
          <Root />
        </MemoryRouter>
      </UserProvider>
    </AuthProvider>
  );
}

function mockApi(overrides: Record<string, unknown> = {}) {
  vi.doMock('@/api', async (importOriginal) => {
    const mod = await importOriginal<typeof import('@/api')>();
    return {
      ...mod,
      getConfig: vi.fn().mockResolvedValue({
        disable_auth: true,
        google_auth_enabled: false,
        local_login_email: 'demo@example.com',
      }),
      getStoredAuthToken: vi.fn(() => null),
      ...overrides,
    };
  });
}

describe('Root Family MVP route gating', () => {
  afterEach(() => {
    // doMock registrations outlive resetModules; drop the per-test ones.
    vi.doUnmock('@/ConfigContext');
    vi.doUnmock('@/components/AppHeader');
    vi.resetModules();
    vi.clearAllMocks();
    localStorage.clear();
  });

  it.each(['/trade-compliance', '/trade-compliance/alice'])(
    'mounts the trade compliance page at %s when enabled',
    async (path) => {
      const getTransactionsWithCompliance = vi
        .fn()
        .mockResolvedValue({ transactions: [] });
      vi.doMock('react-dom/client', () => ({
        createRoot: () => ({ render: vi.fn() }),
      }));
      mockApi({
        getOwners: vi.fn().mockResolvedValue([
          { owner: 'bob', accounts: [] },
          { owner: 'alice', accounts: [] },
        ]),
        getTransactionsWithCompliance,
        complianceForOwner: vi
          .fn()
          .mockResolvedValue({ warnings: [], hold_countdowns: {} }),
      });
      vi.doMock('@/ConfigContext', async (importOriginal) => {
        const mod = await importOriginal<typeof import('@/ConfigContext')>();
        const { useContext } = await import('react');
        return {
          ...mod,
          useConfig: () => {
            const config = useContext(mod.configContext);
            return {
              ...config,
              tabs: { ...config.tabs, 'trade-compliance': true },
            };
          },
        };
      });
      vi.doMock('@/components/AppHeader', () => ({ default: () => null }));
      vi.doMock('@/App.tsx', () => ({ default: AppShellPath }));

      await renderRootAt(path);

      expect(
        await screen.findByRole('heading', { name: 'Trading Compliance' })
      ).toBeInTheDocument();
      expect(screen.queryByTestId('app-shell-path')).not.toBeInTheDocument();
      if (path.endsWith('/alice')) {
        expect(getTransactionsWithCompliance).toHaveBeenCalledWith('alice');
        // Not the first option, so this proves the URL's owner is selected.
        await screen.findByRole('option', { name: 'alice' });
        expect(screen.getByRole('combobox')).toHaveValue('alice');
      }
    }
  );

  it.each(['/reports', '/trade-compliance/alice'])(
    'explains the disabled route %s without discarding the URL',
    async (path) => {
      vi.doMock('react-dom/client', () => ({
        createRoot: () => ({ render: vi.fn() }),
      }));
      mockApi();
      vi.doMock('@/App.tsx', () => ({ default: AppShellPath }));

      await renderRootAt(path);

      expect(
        await screen.findByText(
          "This feature isn't enabled for this application."
        )
      ).toBeInTheDocument();
      expect(screen.queryByTestId('app-shell-path')).not.toBeInTheDocument();
    }
  );
});

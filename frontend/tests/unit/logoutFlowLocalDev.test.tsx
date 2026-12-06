import { fireEvent, render, screen } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';

// Local dev / demo mode (disable_auth=true): there is no session to end, so
// the menu must not offer a Logout control (#11706, superseding the #4802
// flow that exercised clicking it). Exercises the real logout registration in
// src/main.tsx's Root component end to end.
//
// src/setupTests.ts globally stubs react-router-dom's useNavigate with a
// no-op vi.fn() (see #4810), so this test opts back into the real hook.

const mountRoot = async () => {
  document.body.innerHTML = '<div id="root"></div>';
  const { Root } = await import('@/main');
  const { AuthProvider } = await import('@/AuthContext');
  const { UserProvider } = await import('@/UserContext');
  return render(
    <AuthProvider>
      <UserProvider>
        <BrowserRouter>
          <Root />
        </BrowserRouter>
      </UserProvider>
    </AuthProvider>
  );
};

async function setUp(
  extraConfig: Record<string, unknown>,
  token: string | null = null
) {
  vi.doMock('react-dom/client', () => ({
    createRoot: () => ({ render: vi.fn() }),
  }));
  vi.doMock('react-router-dom', async () =>
    vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  );
  vi.doMock('@/api', async (importOriginal) => {
    const mod = await importOriginal<typeof import('@/api')>();
    return {
      ...mod,
      getConfig: vi.fn().mockResolvedValue({
        google_auth_enabled: false,
        google_client_id: '',
        disable_auth: true,
        ...extraConfig,
      }),
      getStoredAuthToken: vi.fn(() => token),
    };
  });
  // Render the real Menu (as App does), not a stand-in.
  vi.doMock('@/App.tsx', async () => {
    const { default: Menu } = await import('@/components/Menu');
    return {
      default: ({ onLogout }: { onLogout?: () => void }) => (
        <Menu onLogout={onLogout} />
      ),
    };
  });
  await mountRoot();
  const preferencesToggle = await screen.findByRole('button', {
    name: i18n.t('app.menuCategories.preferences'),
  });
  fireEvent.click(preferencesToggle);
}

describe('Logout visibility: auth disabled (#11706)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.pushState({}, '', '/portfolio/demo-owner');
  });

  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    window.history.pushState({}, '', '/');
  });

  it('shows no Logout item with a local demo identity', async () => {
    await setUp({ local_login_email: 'demo@example.test' });
    expect(
      screen.queryByRole('menuitem', { name: i18n.t('app.logout') })
    ).toBeNull();
  });

  it('shows no Logout item when no auth mode is configured at all', async () => {
    await setUp({});
    expect(
      screen.queryByRole('menuitem', { name: i18n.t('app.logout') })
    ).toBeNull();
  });

  it('shows the Logout item when auth is enabled and the user is signed in', async () => {
    window.localStorage.setItem(
      'auth.user',
      JSON.stringify({ email: 'demo@example.test' })
    );
    await setUp(
      {
        disable_auth: false,
        google_auth_enabled: true,
        google_client_id: 'test-client',
      },
      'test-token'
    );
    expect(
      await screen.findByRole('menuitem', { name: i18n.t('app.logout') })
    ).toBeInTheDocument();
  });
});

import { render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// #11624: the Support page's endpoints are admin only, so /support no longer
// skips the sign-in wall when the deployment requires sign-in.
// #11638: a local install with sign-in off never shows that wall, so the
// "Local login override" recovery link in DataAdmin (/support#local-login-override)
// stays reachable while signed out.

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.resetModules();
  vi.restoreAllMocks();
  window.history.pushState({}, '', '/');
});

describe('Root: signed-out /support (#11624)', () => {
  it('shows the sign-in wall when sign-in is required', async () => {
    window.history.pushState({}, '', '/support');
    vi.doMock('react-dom/client', () => ({
      createRoot: () => ({ render: vi.fn() }),
    }));
    vi.doMock('@/api', async (importOriginal) => ({
      ...(await importOriginal<typeof import('@/api')>()),
      getConfig: vi.fn().mockResolvedValue({
        google_auth_enabled: true,
        google_client_id: 'client-123',
        disable_auth: false,
      }),
      getStoredAuthToken: vi.fn(() => null),
    }));
    document.body.innerHTML = '<div id="root"></div>';
    const { Root } = await import('@/main');
    const { AuthProvider } = await import('@/AuthContext');
    const { UserProvider } = await import('@/UserContext');

    render(
      <AuthProvider>
        <UserProvider>
          <BrowserRouter>
            <Root />
          </BrowserRouter>
        </UserProvider>
      </AuthProvider>
    );

    await waitFor(() =>
      expect(screen.getByTestId('active-route-marker')).toHaveAttribute(
        'data-route-state',
        'auth'
      )
    );
  });

  it('does not show the sign-in wall on a local install with sign-in off (#11638)', async () => {
    const { LOCAL_LOGIN_RECOVERY_PATH } =
      await import('@/components/support/localLoginPath');
    // The same constant DataAdmin's recovery link uses, so retargeting the
    // link retargets this test with it.
    window.history.pushState({}, '', LOCAL_LOGIN_RECOVERY_PATH);
    vi.doMock('react-dom/client', () => ({
      createRoot: () => ({ render: vi.fn() }),
    }));
    vi.doMock('@/api', async (importOriginal) => ({
      ...(await importOriginal<typeof import('@/api')>()),
      getConfig: vi.fn().mockResolvedValue({
        google_auth_enabled: false,
        disable_auth: true,
      }),
      getStoredAuthToken: vi.fn(() => null),
    }));
    document.body.innerHTML = '<div id="root"></div>';
    const { Root } = await import('@/main');
    const { AuthProvider } = await import('@/AuthContext');
    const { UserProvider } = await import('@/UserContext');

    render(
      <AuthProvider>
        <UserProvider>
          <BrowserRouter>
            <Root />
          </BrowserRouter>
        </UserProvider>
      </AuthProvider>
    );

    // The route markers only render for the loading, config-error and auth
    // states; once config has loaded without a wall, none remain.
    await waitFor(() =>
      expect(screen.queryByTestId('active-route-marker')).toBeNull()
    );
    expect(document.querySelector('[data-route-state="auth"]')).toBeNull();
  });
});

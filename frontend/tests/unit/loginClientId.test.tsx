import { render, screen } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { AUTH_USER_STORAGE_KEY, USER_PROFILE_STORAGE_KEY } from '@/authStorage';

afterEach(() => {
  localStorage.clear();
  vi.resetModules();
});

describe('Root login behaviour', () => {
  it('shows error when clientId is missing', async () => {
    vi.doMock('react-dom/client', () => ({
      createRoot: () => ({ render: vi.fn() }),
    }));

    vi.doMock('@/api', async (importOriginal) => {
      const mod = await importOriginal<typeof import('@/api')>();
      return {
        ...mod,
        getConfig: vi.fn().mockResolvedValue({
          disable_auth: false,
          google_auth_enabled: true,
          google_client_id: '',
        }),
        getStoredAuthToken: vi.fn(),
      };
    });

    vi.doMock('@/LoginPage', () => ({
      default: () => <div data-testid="login-page">login-page</div>,
    }));

    document.body.innerHTML = '<div id="root"></div>';
    const { Root } = await import('@/main');
    render(
      <BrowserRouter>
        <Root />
      </BrowserRouter>
    );
    expect(
      await screen.findByText(/google login is not configured/i)
    ).toBeInTheDocument();
    expect(screen.queryByTestId('login-page')).toBeNull();
  });

  it('skips the login screen when an auth token already exists', async () => {
    vi.doMock('react-dom/client', () => ({
      createRoot: () => ({ render: vi.fn() }),
    }));

    vi.doMock('@/api', async (importOriginal) => {
      const mod = await importOriginal<typeof import('@/api')>();
      return {
        ...mod,
        getConfig: vi.fn().mockResolvedValue({
          disable_auth: false,
          google_auth_enabled: true,
          google_client_id: 'mock-client',
        }),
        getStoredAuthToken: vi.fn(() => 'persisted-token'),
      };
    });

    const loginRender = vi.fn(() => <div data-testid="login-page">login</div>);
    vi.doMock('@/LoginPage', () => ({
      default: loginRender,
    }));

    vi.doMock('@/App.tsx', () => ({
      default: () => <div data-testid="app-shell">app-shell</div>,
    }));

    localStorage.setItem(
      AUTH_USER_STORAGE_KEY,
      JSON.stringify({ email: 'user@example.com' })
    );
    localStorage.setItem(
      USER_PROFILE_STORAGE_KEY,
      JSON.stringify({ email: 'user@example.com' })
    );

    document.body.innerHTML = '<div id="root"></div>';
    const { Root } = await import('@/main');
    render(
      <BrowserRouter>
        <Root />
      </BrowserRouter>
    );

    expect(await screen.findByTestId('app-shell')).toBeInTheDocument();
    expect(loginRender).not.toHaveBeenCalled();
  });

  it('does not show the login screen when backend auth is disabled', async () => {
    vi.doMock('react-dom/client', () => ({
      createRoot: () => ({ render: vi.fn() }),
    }));

    vi.doMock('@/api', async (importOriginal) => {
      const mod = await importOriginal<typeof import('@/api')>();
      return {
        ...mod,
        getConfig: vi.fn().mockResolvedValue({
          disable_auth: true,
          google_auth_enabled: true,
          google_client_id: 'mock-client',
          local_login_email: 'demo@example.com',
        }),
        getStoredAuthToken: vi.fn(() => null),
      };
    });

    const loginRender = vi.fn(() => <div data-testid="login-page">login</div>);
    vi.doMock('@/LoginPage', () => ({
      default: loginRender,
    }));

    vi.doMock('@/App.tsx', () => ({
      default: () => <div data-testid="app-shell">app-shell</div>,
    }));

    document.body.innerHTML = '<div id="root"></div>';
    const { Root } = await import('@/main');
    render(
      <BrowserRouter>
        <Root />
      </BrowserRouter>
    );

    expect(await screen.findByTestId('app-shell')).toBeInTheDocument();
    expect(loginRender).not.toHaveBeenCalled();
  });

  it('shows configuration error when auth is enforced without Google sign-in', async () => {
    vi.doMock('react-dom/client', () => ({
      createRoot: () => ({ render: vi.fn() }),
    }));

    vi.doMock('@/api', async (importOriginal) => {
      const mod = await importOriginal<typeof import('@/api')>();
      return {
        ...mod,
        getConfig: vi.fn().mockResolvedValue({
          disable_auth: false,
          google_auth_enabled: false,
          google_client_id: '',
        }),
        getStoredAuthToken: vi.fn(() => null),
      };
    });

    const loginRender = vi.fn(() => <div data-testid="login-page">login</div>);
    vi.doMock('@/LoginPage', () => ({
      default: loginRender,
    }));

    document.body.innerHTML = '<div id="root"></div>';
    const { Root } = await import('@/main');
    render(
      <BrowserRouter>
        <Root />
      </BrowserRouter>
    );

    expect(
      await screen.findByText(/google login is not configured/i)
    ).toBeInTheDocument();
    expect(loginRender).not.toHaveBeenCalled();
  });

  it('shows login page when awsUiAuth is configured without Google', async () => {
    vi.doMock('react-dom/client', () => ({
      createRoot: () => ({ render: vi.fn() }),
    }));

    vi.doMock('@/api', async (importOriginal) => {
      const mod = await importOriginal<typeof import('@/api')>();
      return {
        ...mod,
        getConfig: vi.fn().mockResolvedValue({
          disable_auth: false,
          google_auth_enabled: false,
          google_client_id: '',
        }),
        getStoredAuthToken: vi.fn(() => null),
      };
    });

    vi.doMock('@/awsUiAuth', async (importOriginal) => {
      const mod = await importOriginal<typeof import('@/awsUiAuth')>();
      return { ...mod, getStoredCognitoIdToken: vi.fn(() => null) };
    });

    const loginRender = vi.fn(() => <div data-testid="login-page">login</div>);
    vi.doMock('@/LoginPage', () => ({ default: loginRender }));

    vi.doMock('@/App.tsx', () => ({
      default: () => <div data-testid="app-shell">app-shell</div>,
    }));

    document.body.innerHTML = '<div id="root"></div>';
    const { Root } = await import('@/main');

    const awsUiAuth = {
      enabled: true as const,
      domain: 'https://auth.example.amazoncognito.com',
      clientId: 'mock-cognito-client',
    };

    render(
      <BrowserRouter>
        <Root awsUiAuth={awsUiAuth} />
      </BrowserRouter>
    );

    expect(await screen.findByTestId('login-page')).toBeInTheDocument();
    expect(screen.queryByText(/google login is not configured/i)).toBeNull();
  });

  // #11624: the signed-out Support page could not save anything (PUT /config
  // needs sign-in), so it is no longer a way past a misconfigured login.
  it('does not show the support route signed out when auth is enforced but Google sign-in is unavailable', async () => {
    vi.doMock('react-dom/client', () => ({
      createRoot: () => ({ render: vi.fn() }),
    }));

    vi.doMock('@/api', async (importOriginal) => {
      const mod = await importOriginal<typeof import('@/api')>();
      return {
        ...mod,
        getConfig: vi.fn().mockResolvedValue({
          disable_auth: false,
          google_auth_enabled: false,
          google_client_id: '',
        }),
        getStoredAuthToken: vi.fn(() => null),
      };
    });

    vi.doMock('@/pages/Support', () => ({
      default: () => <div data-testid="support-page">support-page</div>,
    }));

    window.history.pushState({}, '', '/support');
    document.body.innerHTML = '<div id="root"></div>';
    const { Root } = await import('@/main');
    render(
      <BrowserRouter>
        <Root />
      </BrowserRouter>
    );

    expect(
      await screen.findByText(/google login is not configured/i)
    ).toBeInTheDocument();
    expect(screen.queryByTestId('support-page')).toBeNull();
  });
});

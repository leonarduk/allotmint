import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AppVersion from '@/components/AppVersion';

vi.mock('@/api', () => ({ getApiBase: () => 'http://api.test' }));

describe('AppVersion', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  function stubHealth() {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ version: 'dev' }),
      })
    );
  }

  it('hides the literal "dev" version outside dev builds (#11706)', () => {
    stubHealth();
    vi.stubEnv('DEV', false);
    render(<AppVersion />);
    expect(screen.queryByTestId('app-version')).toBeNull();
  });

  it('keeps the version string visible in dev builds', () => {
    stubHealth();
    vi.stubEnv('DEV', true);
    render(<AppVersion />);
    expect(screen.getByTestId('app-version')).toHaveTextContent(/UI dev/);
  });

  it('renders the backend version from /health', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ version: 'v1.2.3' }),
      })
    );
    vi.stubEnv('DEV', true);
    render(<AppVersion />);
    expect(await screen.findByText(/API v1\.2\.3/)).toBeInTheDocument();
  });

  it('shows ? when the backend version cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    vi.stubEnv('DEV', true);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(<AppVersion />);
    expect(await screen.findByText(/API \?/)).toBeInTheDocument();
  });
});

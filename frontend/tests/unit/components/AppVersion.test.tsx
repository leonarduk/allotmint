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
});

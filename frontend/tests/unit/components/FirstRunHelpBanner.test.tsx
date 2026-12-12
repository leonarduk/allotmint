import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as api from '@/api';
import i18n from '@/i18n';
import {
  FirstRunHelpBanner,
  FIRST_RUN_HELP_DISMISSED_KEY,
} from '@/components/FirstRunHelpBanner';
import { HELP_PAGES } from '@/lib/helpPages';
import { configContext, type ConfigContextValue } from '@/ConfigContext';

const title = () => i18n.t('firstRunHelp.title', 'New to AllotMint?');

function renderBanner(config?: Partial<ConfigContextValue>) {
  const ui = <FirstRunHelpBanner />;
  return render(
    config ? (
      <configContext.Provider value={config as ConfigContextValue}>
        {ui}
      </configContext.Provider>
    ) : (
      ui
    ),
    { wrapper: MemoryRouter }
  );
}

describe('FirstRunHelpBanner', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('points a first-time user at Help and the glossary', () => {
    renderBanner();

    expect(screen.getByRole('region', { name: title() })).toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: i18n.t('firstRunHelp.openHelp', 'Open Help & Getting Started'),
      })
    ).toHaveAttribute('href', '/help');
    expect(
      screen.getByRole('link', {
        name: i18n.t('help.glossaryLink', 'Open the metrics glossary'),
      })
    ).toHaveAttribute('href', '/metrics-explained');
  });

  it('hides the glossary link where /metrics-explained is not mounted (#7476)', () => {
    renderBanner({ tabs: { scenario: false }, disabledTabs: ['scenario'] });

    expect(
      screen.queryByRole('link', {
        name: i18n.t('help.glossaryLink', 'Open the metrics glossary'),
      })
    ).not.toBeInTheDocument();
    // The Help link is unaffected: that page is gated on the `help` tab.
    expect(
      screen.getByRole('link', {
        name: i18n.t('firstRunHelp.openHelp', 'Open Help & Getting Started'),
      })
    ).toBeInTheDocument();
  });

  it('reuses HELP_PAGES copy rather than its own', () => {
    renderBanner();

    const dashboard = HELP_PAGES.find((entry) => entry.mode === 'group')!;
    expect(
      screen.getByRole('link', {
        name: i18n.t(dashboard.titleKey, dashboard.titleDefault),
      })
    ).toHaveAttribute('href', '/?group=all');
    expect(
      screen.getByText(
        i18n.t(dashboard.descriptionKey, dashboard.descriptionDefault)
      )
    ).toBeInTheDocument();
  });

  it('stays dismissed once dismissed', async () => {
    const { unmount } = renderBanner();

    await userEvent.click(
      screen.getByRole('button', {
        name: i18n.t('firstRunHelp.dismiss', "Got it, don't show again"),
      })
    );
    expect(screen.queryByRole('region', { name: title() })).toBeNull();
    expect(window.localStorage.getItem(FIRST_RUN_HELP_DISMISSED_KEY)).toBe(
      'true'
    );

    unmount();
    renderBanner();
    expect(screen.queryByRole('region', { name: title() })).toBeNull();
  });

  it('offers the guided setup, and only where Pension Forecast is on (#12078)', () => {
    const { unmount } = renderBanner();
    expect(
      screen.getByRole('link', {
        name: i18n.t('firstRunHelp.setup', 'Set up your plan'),
      })
    ).toHaveAttribute('href', '/pension/setup');
    unmount();

    renderBanner({
      tabs: {} as ConfigContextValue['tabs'],
      disabledTabs: ['pension'],
    });
    expect(screen.getByRole('region', { name: title() })).toBeInTheDocument();
    expect(
      screen.queryByRole('link', {
        name: i18n.t('firstRunHelp.setup', 'Set up your plan'),
      })
    ).toBeNull();
  });

  it('is hidden when the Help page is disabled', () => {
    renderBanner({
      tabs: {} as ConfigContextValue['tabs'],
      disabledTabs: ['help'],
    });

    expect(screen.queryByRole('region', { name: title() })).toBeNull();
  });

  describe('with a saved plan (#12190)', () => {
    const owners = [{ owner: 'alex', full_name: 'Alex', accounts: ['ISA'] }];
    const renderForOwners = (list: typeof owners | null = owners) =>
      render(<FirstRunHelpBanner owners={list} />, { wrapper: MemoryRouter });

    it('is not shown', async () => {
      const read = vi
        .spyOn(api, 'getPensionSettings')
        .mockResolvedValue({ retirement_age: 60 });
      renderForOwners();

      await waitFor(() => expect(read).toHaveBeenCalledWith('alex'));
      expect(screen.queryByText(title())).not.toBeInTheDocument();
    });

    it('is not painted while the owners are still loading', async () => {
      vi.spyOn(api, 'getPensionSettings').mockResolvedValue({
        retirement_age: 60,
      });
      const { rerender } = renderForOwners(null);
      expect(screen.queryByText(title())).not.toBeInTheDocument();

      rerender(<FirstRunHelpBanner owners={owners} />);
      await waitFor(() => expect(api.getPensionSettings).toHaveBeenCalled());
      expect(screen.queryByText(title())).not.toBeInTheDocument();
    });

    it('is shown while nothing is saved', async () => {
      vi.spyOn(api, 'getPensionSettings').mockResolvedValue({});
      renderForOwners();

      expect(await screen.findByText(title())).toBeInTheDocument();
    });
  });
});

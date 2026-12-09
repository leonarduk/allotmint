import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FIRST_RUN_HELP_DISMISSED_KEY,
  FirstRunHelpBanner,
} from '@/components/FirstRunHelpBanner';
import i18n from '@/i18n';

vi.mock('@/ConfigContext', () => ({
  useConfig: () => ({ tabs: {}, disabledTabs: [] }),
}));

function setWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });
}

function renderBanner() {
  return render(
    <MemoryRouter>
      <FirstRunHelpBanner />
    </MemoryRouter>
  );
}

describe('FirstRunHelpBanner', () => {
  const originalWidth = window.innerWidth;

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    setWidth(originalWidth);
  });

  it('shows the full guide on a wide screen', () => {
    setWidth(1024);
    renderBanner();
    expect(
      screen.getByText(/A quick guide to what each page/)
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show guide' })).toBeNull();
  });

  it('starts collapsed on a phone and expands on demand', () => {
    setWidth(375);
    renderBanner();
    expect(screen.getByText('New to AllotMint?')).toBeInTheDocument();
    expect(screen.queryByText(/A quick guide to what each page/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Show guide' }));
    expect(
      screen.getByText(/A quick guide to what each page/)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Hide guide' }));
    expect(screen.queryByText(/A quick guide to what each page/)).toBeNull();
  });

  it('still dismisses forever from the collapsed state', () => {
    setWidth(375);
    renderBanner();
    fireEvent.click(screen.getByRole('button', { name: /don't show again/i }));
    expect(screen.queryByText('New to AllotMint?')).toBeNull();
    expect(window.localStorage.getItem(FIRST_RUN_HELP_DISMISSED_KEY)).toBe(
      'true'
    );
  });

  it('has the guide toggle strings in every locale', () => {
    for (const lng of ['en', 'de', 'es', 'fr', 'it', 'pt']) {
      const bundle = i18n.getResourceBundle(lng, 'translation');
      expect(bundle.firstRunHelp.showGuide).toBeTruthy();
      expect(bundle.firstRunHelp.hideGuide).toBeTruthy();
    }
  });
});

describe('cashDrag.countedDifference plural', () => {
  it('uses singular for one account and plural otherwise', () => {
    const one = i18n.t('cashDrag.countedDifference', {
      count: 1,
      amount: '£1',
      lng: 'en',
    });
    const many = i18n.t('cashDrag.countedDifference', {
      count: 3,
      amount: '£1',
      lng: 'en',
    });
    expect(one).toContain('1 counted account only');
    expect(many).toContain('3 counted accounts only');
  });

  it('defines both plural forms in every locale', () => {
    for (const lng of ['en', 'de', 'es', 'fr', 'it', 'pt']) {
      const bundle = i18n.getResourceBundle(lng, 'translation');
      expect(bundle.cashDrag.countedDifference_one).toBeTruthy();
      expect(bundle.cashDrag.countedDifference_other).toBeTruthy();
    }
  });
});

import {
  render,
  screen,
  fireEvent,
  createEvent,
  waitFor,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import { axe } from 'jest-axe';

import InfoTip from '@/components/InfoTip';
import MetricsExplanation from '@/pages/MetricsExplanation';
import {
  GlossaryLink,
  GlossaryProvider,
} from '@/components/GlossaryModal';

// The overlay's live sections would otherwise reach for a backend that a unit
// test does not have; the empty payloads exercise the same render path.
vi.mock('@/api', () => ({
  getAlphaVsBenchmark: vi.fn().mockResolvedValue({
    alpha_vs_benchmark: null,
    benchmark: 'VWRL.L',
    series: [],
  }),
  getTrackingError: vi.fn().mockResolvedValue({
    tracking_error: null,
    benchmark: 'VWRL.L',
    active_returns: [],
  }),
  getMaxDrawdown: vi.fn().mockResolvedValue({ max_drawdown: null, series: [] }),
  getGroupAlphaVsBenchmark: vi.fn().mockResolvedValue({
    alpha_vs_benchmark: null,
    benchmark: 'VWRL.L',
    series: [],
  }),
  getGroupTrackingError: vi.fn().mockResolvedValue({
    tracking_error: null,
    benchmark: 'VWRL.L',
    active_returns: [],
  }),
  getGroupMaxDrawdown: vi.fn().mockResolvedValue({ max_drawdown: null, series: [] }),
}));

/**
 * The glossary opens as an overlay over whatever page the user is on (#11616)
 * instead of replacing it, while every entry point keeps its
 * /metrics-explained href so deep links and new-tab still work.
 */
function renderInApp(
  ui: React.ReactNode,
  { enabled = true, path = '/screener' } = {}
) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <GlossaryProvider enabled={enabled}>
        <div data-testid="page-underneath">{ui}</div>
      </GlossaryProvider>
    </MemoryRouter>
  );
}

describe('glossary overlay (#11616)', () => {
  it('renders a real /metrics-explained link so deep links and new tabs still work', () => {
    renderInApp(<GlossaryLink to="/metrics-explained#rsi">Glossary</GlossaryLink>);

    const link = screen.getByRole('link', { name: 'Glossary' });
    expect(link).toHaveAttribute('href', '/metrics-explained#rsi');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens the glossary as a dialog instead of navigating away on a plain click', () => {
    renderInApp(
      <GlossaryLink to="/metrics-explained#max-drawdown">Glossary</GlossaryLink>
    );

    fireEvent.click(screen.getByRole('link', { name: 'Glossary' }));

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveTextContent('Max Drawdown');
    // The page underneath is still mounted — the point of the overlay.
    expect(screen.getByTestId('page-underneath')).toBeInTheDocument();
  });

  it('closes on Escape and restores focus to the control that opened it', () => {
    renderInApp(<GlossaryLink to="/metrics-explained">Glossary</GlossaryLink>);

    const link = screen.getByRole('link', { name: 'Glossary' });
    link.focus();
    fireEvent.click(link);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(link).toHaveFocus();
  });

  it('closes from the dialog’s own close button', () => {
    renderInApp(<GlossaryLink to="/metrics-explained">Glossary</GlossaryLink>);

    fireEvent.click(screen.getByRole('link', { name: 'Glossary' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('scrolls the dialog to the entry the link names', () => {
    const scrolled: string[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn(function (this: HTMLElement) {
      scrolled.push(this.id);
    });
    try {
      renderInApp(
        <GlossaryLink to="/metrics-explained#max-drawdown">Glossary</GlossaryLink>
      );
      fireEvent.click(screen.getByRole('link', { name: 'Glossary' }));

      expect(scrolled).toEqual(['max-drawdown']);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it('hides every glossary link where advanced analytics is off', () => {
    // The route is not mounted there, so a link would be a dead end — the same
    // class of bug as #7476.
    renderInApp(
      <>
        <GlossaryLink to="/metrics-explained">Glossary</GlossaryLink>
        <InfoTip label="What does RSI mean?" to="/metrics-explained#rsi">
          RSI measures momentum.
        </InfoTip>
      </>,
      { enabled: false }
    );

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // The tip still explains the term; only its link to the glossary goes away.
    expect(screen.getByText('RSI measures momentum.')).toBeInTheDocument();
  });

  it('opens from an InfoTip "Learn more" affordance', () => {
    renderInApp(
      <InfoTip label="What does RSI mean?" to="/metrics-explained#rsi">
        RSI measures momentum.
      </InfoTip>
    );

    fireEvent.click(screen.getByRole('button', { name: 'What does RSI mean?' }));
    fireEvent.click(screen.getByRole('link', { name: 'Learn more' }));

    expect(screen.getByRole('dialog')).toHaveTextContent('RSI (Relative Strength Index)');
  });

  it('explains the live figures for the portfolio the user is looking at', async () => {
    renderInApp(<GlossaryLink to="/metrics-explained">Glossary</GlossaryLink>, {
      path: '/performance/alice?days=90',
    });

    fireEvent.click(screen.getByRole('link', { name: 'Glossary' }));

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('alice');
    expect(dialog).toHaveTextContent('90 days');
    await waitFor(() =>
      expect(dialog).not.toHaveTextContent('to see live numbers')
    );
  });

  it('carries the link’s own range into the overlay (#11616 review)', () => {
    // The Performance range picker keeps its selection in component state, so
    // the link is the only place the overlay can learn the window.
    renderInApp(
      <GlossaryLink to="/metrics-explained?days=90#max-drawdown">
        Glossary
      </GlossaryLink>
    );

    fireEvent.click(screen.getByRole('link', { name: 'Glossary' }));

    expect(screen.getByRole('dialog')).toHaveTextContent('90 days');
  });

  it('leaves modified clicks to the browser so a new tab still opens the page', () => {
    // jsdom logs the navigation it cannot perform; the assertion is about the
    // event itself, so keep that noise out of the test output.
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderInApp(<GlossaryLink to="/metrics-explained#rsi">Glossary</GlossaryLink>);

      const link = screen.getByRole('link', { name: 'Glossary' });
      const click = createEvent.click(link, { ctrlKey: true });
      fireEvent(link, click);

      expect(click.defaultPrevented).toBe(false);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('moves to the entry instead of overlaying the glossary page itself', () => {
    // On the full page there is nothing to overlay: the link should still take
    // the reader to the entry it names (#11616 review).
    const scrolled: string[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn(function (this: HTMLElement) {
      scrolled.push(this.id);
    });
    try {
      renderInApp(
        <>
          <GlossaryLink to="/metrics-explained#max-drawdown">Glossary</GlossaryLink>
          <MetricsExplanation />
        </>,
        { path: '/metrics-explained' }
      );

      fireEvent.click(screen.getByRole('link', { name: 'Glossary' }));

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(scrolled).toEqual(['max-drawdown']);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it('has no accessibility violations', async () => {
    const { container } = renderInApp(
      <GlossaryLink to="/metrics-explained#rsi">Glossary</GlossaryLink>
    );
    fireEvent.click(screen.getByRole('link', { name: 'Glossary' }));

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});

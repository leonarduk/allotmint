import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, it, expect } from 'vitest';
import { axe } from 'jest-axe';
import InfoTip from '@/components/InfoTip';

describe('InfoTip', () => {
  it('renders a labelled trigger button and keeps the popover closed by default', () => {
    render(
      <InfoTip label="What does RSI mean?">RSI measures momentum.</InfoTip>
    );

    const button = screen.getByRole('button', { name: 'What does RSI mean?' });
    expect(button).toHaveAttribute('aria-expanded', 'false');

    const tooltip = screen.getByRole('tooltip', { hidden: true });
    expect(tooltip).toHaveTextContent('RSI measures momentum.');
  });

  it('opens the popover on click and closes it again on a second click', () => {
    render(
      <InfoTip label="What does RSI mean?">RSI measures momentum.</InfoTip>
    );

    const button = screen.getByRole('button', { name: 'What does RSI mean?' });
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes when Escape is pressed', () => {
    render(
      <InfoTip label="What does RSI mean?">RSI measures momentum.</InfoTip>
    );

    const button = screen.getByRole('button', { name: 'What does RSI mean?' });
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('does not render a "Learn more" link when no `to` is given', () => {
    render(
      <InfoTip label="What does RSI mean?">RSI measures momentum.</InfoTip>
    );
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('renders a "Learn more" link pointing at the glossary anchor when `to` is given', () => {
    render(
      <InfoTip label="What does RSI mean?" to="/metrics-explained#rsi">
        RSI measures momentum.
      </InfoTip>
    );

    const link = screen.getByRole('link', { name: 'Learn more' });
    expect(link).toHaveAttribute('href', '/metrics-explained#rsi');
  });

  it('navigates client-side via router Link (no full page reload) inside a Router', () => {
    // Outside a Router, InfoTip falls back to a plain <a> (see the test
    // above) so it still works in component tests rendered without one.
    // Inside a Router — which the real app always is — it must use
    // react-router's Link so "Learn more" navigates client-side instead of
    // reloading the page. Proven here by asserting the click actually swaps
    // the rendered route within the same MemoryRouter, which only happens
    // for a router Link — a plain <a> click is a real navigation that jsdom
    // does not implement and cannot change the rendered route.
    render(
      <MemoryRouter initialEntries={['/somewhere']}>
        <Routes>
          <Route
            path="/somewhere"
            element={
              <InfoTip label="What does RSI mean?" to="/metrics-explained">
                RSI measures momentum.
              </InfoTip>
            }
          />
          <Route path="/metrics-explained" element={<div>glossary page</div>} />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('link', { name: 'Learn more' }));
    expect(screen.getByText('glossary page')).toBeInTheDocument();
  });

  it('stops a click on the trigger from reaching an ancestor click handler', () => {
    const onAncestorClick = () => {
      throw new Error('ancestor click handler should not fire');
    };

    render(
      <div onClick={onAncestorClick}>
        <InfoTip label="What does RSI mean?">RSI measures momentum.</InfoTip>
      </div>
    );

    expect(() =>
      fireEvent.click(
        screen.getByRole('button', { name: 'What does RSI mean?' })
      )
    ).not.toThrow();
  });

  describe('viewport-aware placement (#7364)', () => {
    // setupTests stubs every element's offsetHeight to 600px, so the popover
    // "measures" 600px tall here: 1000px of room fits it, 20px does not.
    function renderWithTriggerTop(top: number) {
      const { container } = render(
        <InfoTip label="What does RSI mean?">RSI measures momentum.</InfoTip>
      );
      const root = container.firstElementChild as HTMLElement;
      root.getBoundingClientRect = () =>
        ({
          top,
          bottom: top + 18,
          left: 0,
          right: 18,
          width: 18,
          height: 18,
        }) as DOMRect;
      return screen.getByRole('button', { name: 'What does RSI mean?' });
    }

    it('shows the popover above the trigger when there is room above', () => {
      fireEvent.click(renderWithTriggerTop(1000));
      expect(screen.getByRole('tooltip')).toHaveAttribute(
        'data-placement',
        'above'
      );
    });

    it('flips the popover below the trigger near the top of the viewport', () => {
      fireEvent.click(renderWithTriggerTop(20));
      expect(screen.getByRole('tooltip')).toHaveAttribute(
        'data-placement',
        'below'
      );
    });

    it('re-measures on hover, which shows the popover without a click', () => {
      const button = renderWithTriggerTop(20);
      fireEvent.mouseEnter(button.parentElement as HTMLElement);
      expect(screen.getByRole('tooltip', { hidden: true })).toHaveAttribute(
        'data-placement',
        'below'
      );
    });
  });

  it('has no accessibility violations', async () => {
    const { container } = render(
      <InfoTip label="What does RSI mean?" to="/metrics-explained#rsi">
        RSI measures momentum.
      </InfoTip>
    );
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('moves a popover near the right edge back onto the screen', () => {
    const root = document.documentElement;
    Object.defineProperty(root, 'clientWidth', {
      configurable: true,
      value: 375,
    });
    render(
      <InfoTip label="What does RSI mean?">RSI measures momentum.</InfoTip>
    );
    const button = screen.getByRole('button');
    button.parentElement!.getBoundingClientRect = () =>
      ({ left: 300, top: 500 }) as DOMRect;
    const popover = document.getElementById(
      button.getAttribute('aria-controls')!
    )!;
    Object.defineProperty(popover, 'offsetWidth', { value: 262 });
    fireEvent.click(button);
    // 300 + 262 + 8 overruns the 375px screen by 195.
    expect(popover).toHaveStyle({ left: '-195px' });
    Reflect.deleteProperty(root, 'clientWidth');
  });
});

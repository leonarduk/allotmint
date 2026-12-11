import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { GlossarySurface } from '@/components/GlossarySurface';
import GlossaryTerm from '@/components/GlossaryTerm';
import { saveMenuView } from '@/lib/menuView';
import { RETIREMENT_GLOSSARY } from '@/lib/retirementGlossary';
import { PENSION_METHODS } from '@/utils/takeHomePay';

const sources = import.meta.glob('../../../src/**/*.tsx', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
const ids = RETIREMENT_GLOSSARY.map((entry) => entry.id);

describe('GlossaryTerm (#12132)', () => {
  it('is only ever given an id the glossary has', () => {
    const used = Object.values(sources).flatMap((source) =>
      [...source.matchAll(/<GlossaryTerm[^>]*?\bid="([^"]+)"/g)].map(
        (match) => match[1]
      )
    );
    // The payment methods build their ids from the method names.
    used.push(...PENSION_METHODS.map((id) => id.replace(/_/g, '-')));
    expect(used.length).toBeGreaterThan(PENSION_METHODS.length);
    for (const id of used) expect(ids).toContain(id);
  });

  it('opens the glossary definition in place from the keyboard', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <GlossaryTerm id="net-pay" named />
      </MemoryRouter>
    );
    const button = screen.getByRole('button', {
      name: 'What does Net pay arrangement mean?',
    });
    expect(screen.getByText('Net pay arrangement')).toBeInTheDocument();
    await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const entry = RETIREMENT_GLOSSARY.find((e) => e.id === 'net-pay');
    expect(screen.getByRole('tooltip')).toHaveTextContent(entry!.detail);
    expect(screen.getByRole('link')).toHaveAttribute(
      'href',
      '/metrics-explained#net-pay'
    );
  });
});

describe('Glossary section order (#12132)', () => {
  afterEach(() => act(() => saveMenuView('advanced')));

  const headings = () => {
    render(
      <MemoryRouter>
        <GlossarySurface />
      </MemoryRouter>
    );
    return screen
      .getAllByRole('heading', { level: 2 })
      .map((heading) => heading.textContent);
  };

  it('renders an entry for every id a tip can point at', () => {
    render(
      <MemoryRouter>
        <GlossarySurface />
      </MemoryRouter>
    );
    for (const id of ids) {
      expect(document.getElementById(id)).not.toBeNull();
    }
  });

  it('leads with retirement terms under the simple menu', () => {
    saveMenuView('simple');
    expect(headings()[0]).toBe('Retirement terms');
  });

  it('keeps them after the other terms under the full menu', () => {
    saveMenuView('advanced');
    expect(headings().indexOf('Retirement terms')).toBeGreaterThan(0);
  });
});

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import SectionCard from '@/components/SectionCard';

describe('SectionCard', () => {
  it('names its disclosure button after the section and reports its state (#11625)', async () => {
    render(
      <SectionCard title="Logs">
        <p>Body text</p>
      </SectionCard>
    );
    const button = screen.getByRole('button', { name: 'Logs' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Body text')).toBeNull();
    // The heading is the button, so it is the click target too.
    expect(screen.getByRole('heading', { name: 'Logs' })).toContainElement(
      button
    );
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Body text')).toBeVisible();
  });

  it('starts open when asked', () => {
    render(
      <SectionCard title="Logs" defaultOpen>
        <p>Body text</p>
      </SectionCard>
    );
    expect(screen.getByRole('button', { name: 'Logs' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
  });
});

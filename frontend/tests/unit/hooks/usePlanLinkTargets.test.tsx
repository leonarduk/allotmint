import { render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { useLinkedContributionField } from '@/hooks/useLinkedContributionField';
import { useRequestedTransaction } from '@/hooks/useRequestedTransaction';

const at = (path: string) =>
  function Wrapper({ children }: { children: React.ReactNode }) {
    return <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>;
  };

describe('where plan status links land (#12187)', () => {
  const follow = (account: string | undefined, path: string) => {
    const open = vi.fn();
    const { result } = renderHook(
      () => {
        useRequestedTransaction(account, open);
        return useLocation().search;
      },
      { wrapper: at(path) }
    );
    return { open, search: result.current };
  };

  it('opens the add-transaction form once the named account is selected', () => {
    const { open, search } = follow(
      'sipp',
      '/accounts?owner=alex&account=sipp&add=transaction'
    );
    expect(open).toHaveBeenCalledTimes(1);
    expect(search).toBe('?owner=alex&account=sipp');
  });

  it.each([
    [undefined, '/accounts?owner=alex&account=sipp&add=transaction'],
    ['sipp', '/accounts?owner=alex&add=transaction'],
    ['sipp', '/accounts?owner=alex&account=sipp'],
  ])('waits with account %s at %s', (account, path) => {
    expect(follow(account, path).open).not.toHaveBeenCalled();
  });

  function Field({ reveal }: { reveal: () => void }) {
    useLinkedContributionField('alex', false, reveal);
    return (
      <details>
        <summary>You</summary>
        <div id="planned-contribution">
          <input aria-label="Planned" />
        </div>
      </details>
    );
  }

  it('opens the section holding the planned amount and focuses it', () => {
    const reveal = vi.fn();
    render(<Field reveal={reveal} />, {
      wrapper: at('/pension/forecast?owner=alex#planned-contribution'),
    });
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Planned')).toHaveFocus();
  });

  it('leaves the page alone while another person is on screen', () => {
    const reveal = vi.fn();
    render(<Field reveal={reveal} />, {
      wrapper: at('/pension/forecast?owner=sam#planned-contribution'),
    });
    expect(reveal).not.toHaveBeenCalled();
  });
});

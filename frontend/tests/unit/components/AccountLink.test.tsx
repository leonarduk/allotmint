import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useContext, type ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { AccountLink } from '@/components/AccountLink';
import { configContext, type ConfigContextValue } from '@/ConfigContext';
import { joinNodes, withNode } from '@/utils/accountSentences';

function Where() {
  const { pathname, search } = useLocation();
  return <p data-testid="where">{pathname + search}</p>;
}

function AccountsOff({ children }: { children: ReactNode }) {
  const config = useContext(configContext);
  const value: ConfigContextValue = { ...config, disabledTabs: ['accounts'] };
  return (
    <configContext.Provider value={value}>{children}</configContext.Provider>
  );
}

const renderInRouter = (ui: ReactNode) =>
  render(
    <MemoryRouter>
      {ui}
      <Where />
    </MemoryRouter>
  );

describe('AccountLink', () => {
  it('links the shown name to the owner and account id', async () => {
    renderInRouter(
      <AccountLink owner="alex" account="SAVINGS">
        Rainy Day Savings
      </AccountLink>
    );
    const link = screen.getByRole('link', { name: 'Rainy Day Savings' });
    expect(link).toHaveAttribute(
      'href',
      '/accounts?owner=alex&account=SAVINGS'
    );
    expect(link).toHaveClass('underline');
    await userEvent.tab();
    expect(link).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByTestId('where')).toHaveTextContent(
      '/accounts?owner=alex&account=SAVINGS'
    );
  });

  it('encodes ids that are not URL-safe', () => {
    renderInRouter(
      <AccountLink owner="alex" account="ISA & cash">
        ISA
      </AccountLink>
    );
    expect(screen.getByRole('link')).toHaveAttribute(
      'href',
      '/accounts?owner=alex&account=ISA+%26+cash'
    );
  });

  it.each([
    [null, 'isa'],
    ['alex', undefined],
  ])('is plain text without an owner or account (%s, %s)', (owner, account) => {
    renderInRouter(
      <AccountLink owner={owner} account={account}>
        ISA
      </AccountLink>
    );
    expect(screen.getByText('ISA')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('is plain text when the accounts page is switched off', () => {
    renderInRouter(
      <AccountsOff>
        <AccountLink owner="alex" account="isa">
          ISA
        </AccountLink>
      </AccountsOff>
    );
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('sentences with account names', () => {
  it('puts an element where the placeholder was', () => {
    const { container } = render(
      <p>{withNode((name) => `${name} is excluded`, <b key="b">SIPP</b>)}</p>
    );
    expect(container.querySelector('b')).toHaveTextContent('SIPP');
    expect(container).toHaveTextContent('SIPP is excluded');
  });

  it('fills every occurrence of a repeated placeholder', () => {
    const { container } = render(
      <p>{withNode((name) => `${name}: close ${name}`, <b>SIPP</b>)}</p>
    );
    expect(container.querySelectorAll('b')).toHaveLength(2);
    expect(container).toHaveTextContent('SIPP: close SIPP');
  });

  it('keeps a translation that has no placeholder', () => {
    const { container } = render(<p>{withNode(() => 'Nothing', <b />)}</p>);
    expect(container).toHaveTextContent('Nothing');
    expect(container.querySelector('b')).toBeNull();
  });

  it('separates a list of names', () => {
    const { container } = render(
      <p>
        {joinNodes([
          { key: 'a', node: 'ISA' },
          { key: 'b', node: 'SIPP' },
        ])}
      </p>
    );
    expect(container).toHaveTextContent('ISA, SIPP');
  });
});

import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useConfig } from '../ConfigContext';
import { accountPagePath, isModeEnabled } from '../routes/registry';

type Props = {
  /** The owner id (not the display name) of the person holding the account. */
  owner: string | null | undefined;
  /** The account id (`account_type`), not the name shown for it. */
  account: string | null | undefined;
  className?: string;
  children: ReactNode;
};

/**
 * An account's name, linking to it on the Accounts page. Plain text when the
 * owner or account is unknown, or that page is switched off.
 */
export function AccountLink({
  owner,
  account,
  className = '',
  children,
}: Props) {
  const { tabs, disabledTabs } = useConfig();
  if (!owner || !account || !isModeEnabled('accounts', tabs, disabledTabs)) {
    return <>{children}</>;
  }
  return (
    <Link
      to={accountPagePath(owner, account)}
      // Inherit the surrounding colour so the name stays readable on any
      // background; the underline is what marks it as a link.
      style={{ color: 'inherit' }}
      className={`underline underline-offset-2 hover:decoration-2 ${className}`.trim()}
    >
      {children}
    </Link>
  );
}

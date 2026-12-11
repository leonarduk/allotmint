import type { Location } from 'react-router-dom';

import { useConfig } from '../ConfigContext';
import { accountPagePath, isModeEnabled } from '../routes/registry';
import { RECONCILE_PARAM } from './useRequestedReconcile';

/**
 * The pages where an account's data is updated and reconciled. `dashboard` is
 * the Dashboard view to open them from; its other query settings are kept.
 */
export function useAccountLinks(
  dashboard: Pick<Location, 'pathname' | 'search'>
) {
  const { tabs, disabledTabs } = useConfig();
  const accountsPageEnabled = isModeEnabled('accounts', tabs, disabledTabs);
  return (owner: string, accountType: string) => {
    const onDashboard = (extra: Record<string, string>) => {
      const params = new URLSearchParams(dashboard.search);
      params.delete('account');
      Object.entries({ owner, ...extra }).forEach(([key, value]) =>
        params.set(key, value)
      );
      return { pathname: dashboard.pathname, search: `?${params.toString()}` };
    };
    return {
      update: accountsPageEnabled
        ? accountPagePath(owner, accountType)
        : onDashboard({}),
      reconcile: onDashboard({ [RECONCILE_PARAM]: accountType }),
    };
  };
}

import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useConfig } from '../ConfigContext';
import type { Mode } from '../modes';
import { isModeEnabled } from '../pageManifest';

export type AlertTab = 'recent' | 'settings';

// One page over two existing modes (#12205), each keeping its own URL and
// disabled-tab setting, as Trading compliance does.
const TABS: { id: AlertTab; mode: Mode; path: string }[] = [
  { id: 'recent', mode: 'alerts', path: '/alerts' },
  { id: 'settings', mode: 'alertsettings', path: '/alert-settings' },
];

/** Recent / Settings links shared by the Alerts and Alert settings pages. */
export default function AlertTabs({ tab }: { tab: AlertTab }) {
  const { t } = useTranslation();
  const { tabs, disabledTabs } = useConfig();
  const visible = TABS.filter(
    (item) => item.id === tab || isModeEnabled(item.mode, tabs, disabledTabs)
  );
  if (visible.length < 2) return null;
  return (
    <nav aria-label={t('alerts.tabs.label')} className="mb-3 flex flex-wrap gap-2">
      {visible.map((item) => (
        <Link
          key={item.id}
          to={item.path}
          aria-current={item.id === tab ? 'page' : undefined}
          className={
            item.id === tab
              ? 'rounded bg-blue-700 px-3 py-1 text-white!'
              : 'rounded bg-[var(--surface-muted-bg)] px-3 py-1 text-[var(--surface-card-color)]!'
          }
        >
          {t(`alerts.tabs.${item.id}`)}
        </Link>
      ))}
    </nav>
  );
}

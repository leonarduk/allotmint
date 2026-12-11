import { useTranslation } from 'react-i18next';
import DiagnosticsView from '../components/support/DiagnosticsView';
import SettingsView from '../components/support/SettingsView';
import StatusView from '../components/support/StatusView';
import { useSettingsForm } from '../components/support/useSettingsForm';
import {
  useSupportLocation,
  type View,
  VIEWS,
} from '../components/support/useSupportLocation';

function ViewTabs({
  view,
  onSelect,
}: {
  view: View;
  onSelect: (view: View) => void;
}) {
  const { t } = useTranslation();
  return (
    <nav
      aria-label={t('support.settings.viewNav')}
      className="flex gap-2 border-b pb-2"
    >
      {VIEWS.map((item) => (
        <button
          key={item}
          type="button"
          aria-current={item === view ? 'page' : undefined}
          onClick={() => onSelect(item)}
          className={`rounded px-3 py-1 ${
            item === view ? 'bg-blue-600 text-white' : ''
          }`}
        >
          {t(`support.settings.views.${item}`)}
        </button>
      ))}
    </nav>
  );
}

export default function Support() {
  const { t } = useTranslation();
  // Held here so unsaved edits survive a change of view.
  const form = useSettingsForm();
  const location = useSupportLocation();
  const { view } = location;
  return (
    <div className="container mx-auto max-w-4xl space-y-6 p-4">
      <header>
        <h1 className="mb-1 text-2xl font-bold md:text-4xl">
          {t('support.title')}
        </h1>
      </header>
      <ViewTabs view={view} onSelect={location.showView} />
      {view === 'status' && <StatusView onMcpRestarted={form.mcp.refresh} />}
      {view === 'diagnostics' && <DiagnosticsView />}
      {view === 'settings' && (
        <SettingsView
          form={form}
          group={location.group}
          query={location.query}
          onGroup={location.showGroup}
          onQuery={location.search}
        />
      )}
    </div>
  );
}

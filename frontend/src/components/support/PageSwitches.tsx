import { useTranslation } from 'react-i18next';
import { pageName, pagesByMenu } from './pageNames';
import { TAB_KEYS } from './settingsMeta';
import type { TabPluginId } from '../../tabPlugins';
import type { SettingsForm } from './useSettingsForm';

function PageSwitch({ tab, form }: { tab: TabPluginId; form: SettingsForm }) {
  const { t } = useTranslation();
  const id = `tabs.${tab}`;
  const name = pageName(t, tab);
  return (
    <div>
      <label className="font-medium">
        <input
          type="checkbox"
          checked={Boolean(form.value(id))}
          onChange={(e) => form.change(id, e.target.checked)}
          className="mr-1"
        />
        {name}
      </label>
      {name !== tab && (
        <code aria-hidden="true" className="ml-1 text-xs opacity-60">
          {tab}
        </code>
      )}
    </div>
  );
}

export default function PageSwitches({
  form,
  tabs = TAB_KEYS,
}: {
  form: SettingsForm;
  tabs?: readonly TabPluginId[];
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-3">
      <h4 className="font-semibold">{t('support.config.tabsEnabled')}</h4>
      {pagesByMenu(tabs).map((entry) => (
        <fieldset
          key={entry.menu}
          className="rounded border border-[var(--surface-card-border)] p-2"
        >
          <legend className="px-1 text-sm">
            {t(`app.menuCategories.${entry.menu}`, entry.menu)}
          </legend>
          <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
            {entry.tabs.map((tab) => (
              <PageSwitch key={tab} tab={tab} form={form} />
            ))}
          </div>
        </fieldset>
      ))}
    </div>
  );
}

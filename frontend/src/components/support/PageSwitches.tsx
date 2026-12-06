import { useTranslation } from 'react-i18next';
import { pageName, pagesByMenu } from './pageNames';
import { LOCKED_TAB, TAB_KEYS } from './settingsMeta';
import type { TabPluginId } from '../../tabPlugins';
import type { SettingsForm } from './useSettingsForm';

function PageSwitch({ tab, form }: { tab: TabPluginId; form: SettingsForm }) {
  const { t } = useTranslation();
  const id = `tabs.${tab}`;
  const name = pageName(t, tab);
  const checked = Boolean(form.value(id));
  // Turning this page off would hide the switch that turns it back on; it can
  // still be turned on if config.yaml left it off.
  const locked = tab === LOCKED_TAB && Boolean(form.savedValue(id));
  const noteId = `page-switch-${tab}-locked`;
  return (
    <div>
      <label className="font-medium">
        <input
          type="checkbox"
          checked={checked}
          disabled={locked}
          aria-describedby={locked ? noteId : undefined}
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
      {locked && (
        <p id={noteId} className="ml-5 text-xs opacity-80">
          {t('support.settings.supportLocked')}
        </p>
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

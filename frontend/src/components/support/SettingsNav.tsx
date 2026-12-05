import { useTranslation } from 'react-i18next';
import { GROUP_IDS } from './settingsMeta';
import type { SettingsForm } from './useSettingsForm';

interface Props {
  /** The group on show; null while search results are. */
  active: string | null;
  form: SettingsForm;
  onSelect: (group: string) => void;
}

/** The group list: buttons on a wide screen, a select on a phone. */
export default function SettingsNav({ active, form, onSelect }: Props) {
  const { t } = useTranslation();
  const label = (group: string) => {
    const name = t(`support.settings.groups.${group}`);
    const count = form.changedIds(group).length;
    return count
      ? `${name} (${t('support.settings.unsaved', { count })})`
      : name;
  };
  return (
    <>
      <select
        aria-label={t('support.settings.groupSelect')}
        value={active ?? ''}
        onChange={(e) => onSelect(e.target.value)}
        className="w-full rounded border p-2 md:hidden"
      >
        {active === null && <option value="">—</option>}
        {GROUP_IDS.map((group) => (
          <option key={group} value={group}>
            {label(group)}
          </option>
        ))}
      </select>
      <nav
        aria-label={t('support.settings.groupNav')}
        className="hidden w-56 shrink-0 md:block"
      >
        <ul className="space-y-1">
          {GROUP_IDS.map((group) => (
            <li key={group}>
              <button
                type="button"
                aria-current={group === active ? 'true' : undefined}
                onClick={() => onSelect(group)}
                className={`w-full rounded px-2 py-1 text-left text-sm ${
                  group === active ? 'bg-blue-600 text-white' : ''
                }`}
              >
                {label(group)}
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </>
  );
}

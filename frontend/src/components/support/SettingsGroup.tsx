import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import AiPicker from './AiPicker';
import ChangeSummary from './ChangeSummary';
import McpSettings from './McpSettings';
import NotificationExtras from './NotificationExtras';
import PageSwitches from './PageSwitches';
import SaveBar from './SaveBar';
import type { GroupContents } from './searchSettings';
import SettingField from './SettingField';
import { settingMeta } from './settingsMeta';
import { useDangerConfirmation } from './useDangerConfirmation';
import type { SettingsForm } from './useSettingsForm';

function bySubgroup(keys: string[]): [string, string[]][] {
  const result = new Map<string, string[]>();
  keys.forEach((key) => {
    const { subgroup } = settingMeta(key);
    result.set(subgroup, [...(result.get(subgroup) ?? []), key]);
  });
  return Array.from(result);
}

function Fields({ keys, form }: { keys: string[]; form: SettingsForm }) {
  const { t } = useTranslation();
  const sections = bySubgroup(keys);
  return (
    <>
      {sections.map(([subgroup, members]) => (
        <div key={subgroup} className="space-y-3">
          {sections.length > 1 && (
            <h4 className="font-semibold">
              {t(`support.settings.subgroups.${subgroup}`)}
            </h4>
          )}
          {members.map((key) => (
            <SettingField key={key} settingKey={key} form={form} />
          ))}
        </div>
      ))}
    </>
  );
}

interface Props {
  contents: GroupContents;
  form: SettingsForm;
  /** Search results show matching settings only, without the group's tools. */
  filtered: boolean;
}

export default function SettingsGroup({ contents, form, filtered }: Props) {
  const { t } = useTranslation();
  const { group, keys, tabs } = contents;
  const confirmation = useDangerConfirmation(group, form);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (confirmation.blocked) return;
    void form.saveGroup(group);
  };
  return (
    <section className="space-y-4">
      <h3 className="text-lg font-semibold">
        {t(`support.settings.groups.${group}`)}
      </h3>
      {group === 'chat' && !filtered && <AiPicker />}
      <form onSubmit={submit} className="space-y-4">
        {tabs.length > 0 && <PageSwitches form={form} tabs={tabs} />}
        <Fields keys={keys} form={form} />
        {group === 'chat' && !filtered && <McpSettings form={form} />}
        <ChangeSummary group={group} form={form} confirmation={confirmation} />
        <SaveBar group={group} form={form} confirmation={confirmation} />
      </form>
      {group === 'notifications' && !filtered && <NotificationExtras />}
    </section>
  );
}

import { useTranslation } from 'react-i18next';
import { groupContents, searchSettings } from './searchSettings';
import SettingsGroup from './SettingsGroup';
import SettingsNav from './SettingsNav';
import type { SettingsForm } from './useSettingsForm';

interface Props {
  form: SettingsForm;
  group: string;
  query: string;
  onGroup: (group: string) => void;
  onQuery: (query: string) => void;
}

function Results({ form, group, query }: Omit<Props, 'onGroup' | 'onQuery'>) {
  const { t } = useTranslation();
  const saved = form.loaded?.saved ?? {};
  if (!query.trim()) {
    return (
      <SettingsGroup
        key={group}
        contents={groupContents(saved, group)}
        form={form}
        filtered={false}
      />
    );
  }
  const matches = searchSettings(t, saved, query);
  const count = matches.reduce(
    (sum, entry) => sum + entry.keys.length + entry.tabs.length,
    0
  );
  return (
    <div className="space-y-6">
      <p role="status">{t('support.settings.matches', { count })}</p>
      {matches.map((entry) => (
        <SettingsGroup
          key={entry.group}
          contents={entry}
          form={form}
          filtered
        />
      ))}
    </div>
  );
}

function LoadFailure({ form }: { form: SettingsForm }) {
  const { t } = useTranslation();
  return (
    <div>
      <p role="alert" className="text-red-600">
        {t('support.settings.loadError', { message: form.loadError })}
      </p>
      <button
        type="button"
        onClick={form.load}
        className="mt-2 rounded border px-4 py-2"
      >
        {t('common.retry')}
      </button>
    </div>
  );
}

export default function SettingsView(props: Props) {
  const { t } = useTranslation();
  const { form, group, query, onGroup, onQuery } = props;
  if (form.loadError) return <LoadFailure form={form} />;
  if (!form.loaded) return <p>{t('common.loading')}</p>;
  return (
    <div className="space-y-4">
      <input
        type="search"
        aria-label={t('support.settings.search')}
        placeholder={t('support.settings.search')}
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        className="w-full rounded border px-2 py-2"
      />
      <div className="flex flex-col gap-4 md:flex-row">
        <SettingsNav
          active={query.trim() ? null : group}
          form={form}
          onSelect={onGroup}
        />
        <div className="min-w-0 flex-1">
          <Results form={form} group={group} query={query} />
        </div>
      </div>
    </div>
  );
}

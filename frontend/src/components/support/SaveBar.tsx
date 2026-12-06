import { useTranslation } from 'react-i18next';
import { idLabel } from './changeText';
import type { DangerConfirmation } from './useDangerConfirmation';
import type { SettingsForm } from './useSettingsForm';

function SaveStatus({ group, form }: { group: string; form: SettingsForm }) {
  const { t } = useTranslation();
  const save = form.save?.group === group ? form.save : null;
  const unsaved = form.changedIds(group).length;
  let text = unsaved
    ? t('support.settings.unsaved', { count: unsaved })
    : t('support.settings.noChanges');
  if (save?.status === 'saving') text = t('support.status.saving');
  if (save?.status === 'saved' && !unsaved) {
    text = save.restartIds.length
      ? t('support.settings.savedNeedsRestart', {
          settings: save.restartIds.map((id) => idLabel(t, id)).join(', '),
        })
      : t('support.status.saved');
  }
  if (save?.status === 'error') {
    text = `${t('support.status.error')}: ${save.error?.message ?? ''}`;
  }
  return (
    <span
      role="status"
      className={`text-sm ${save?.status === 'error' ? 'text-red-600' : ''}`}
    >
      {text}
    </span>
  );
}

export default function SaveBar({
  group,
  form,
  confirmation,
}: {
  group: string;
  form: SettingsForm;
  confirmation: DangerConfirmation;
}) {
  const { t } = useTranslation();
  const clean = form.changedIds(group).length === 0;
  const saving = form.save?.status === 'saving';
  const name = t(`support.settings.groups.${group}`);
  return (
    <div className="flex flex-wrap items-center gap-2 border-t pt-3">
      <button
        type="submit"
        disabled={clean || saving || confirmation.blocked}
        aria-label={t('support.settings.saveGroup', { group: name })}
        className="rounded bg-green-600 px-4 py-2 text-white disabled:opacity-50"
      >
        {t('support.config.save')}
      </button>
      <button
        type="button"
        disabled={clean || saving}
        onClick={() => form.discard(group)}
        className="rounded border px-4 py-2 disabled:opacity-50"
      >
        {t('support.settings.discard')}
      </button>
      <SaveStatus group={group} form={form} />
    </div>
  );
}

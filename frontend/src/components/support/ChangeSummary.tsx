import { useTranslation } from 'react-i18next';
import { formatValue, idLabel } from './changeText';
import { isDangerous, needsRestart } from './settingsMeta';
import type { DangerConfirmation } from './useDangerConfirmation';
import type { SettingsForm } from './useSettingsForm';

function ChangeRow({ id, form }: { id: string; form: SettingsForm }) {
  const { t } = useTranslation();
  const notes = [
    isDangerous(id) ? t('support.settings.flags.dangerousShort') : null,
    needsRestart(id) ? t('support.settings.flags.restartShort') : null,
  ].filter(Boolean);
  return (
    <li>
      <span className="font-medium">{idLabel(t, id)}</span>
      {': '}
      {t('support.settings.change', {
        from: formatValue(t, form.savedValue(id)),
        to: formatValue(t, form.value(id)),
      })}
      {notes.length > 0 && (
        <span className="ml-1 text-amber-700 dark:text-amber-400">
          ({notes.join(', ')})
        </span>
      )}
    </li>
  );
}

interface Props {
  group: string;
  form: SettingsForm;
  confirmation: DangerConfirmation;
}

/**
 * What the group's Save will change, before it is pressed. A change to a
 * setting that can lock people out or move data has to be confirmed (#11625).
 */
export default function ChangeSummary({ group, form, confirmation }: Props) {
  const { t } = useTranslation();
  const ids = form.changedIds(group);
  if (!ids.length) return null;
  const headingId = `pending-changes-${group}`;
  return (
    <section
      aria-labelledby={headingId}
      className="space-y-2 rounded border border-[var(--surface-card-border)] p-2 text-sm"
    >
      <h4 id={headingId} className="font-semibold">
        {t('support.settings.pendingChanges')}
      </h4>
      <ul className="list-disc space-y-1 pl-5 break-words">
        {ids.map((id) => (
          <ChangeRow key={id} id={id} form={form} />
        ))}
      </ul>
      {confirmation.needed && (
        <label className="block font-medium">
          <input
            type="checkbox"
            checked={confirmation.confirmed}
            onChange={(e) => confirmation.setConfirmed(e.target.checked)}
            className="mr-1"
          />
          {t('support.settings.confirmDangerous')}
        </label>
      )}
    </section>
  );
}

import { useId, useState, type SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  deletePensionPlanNote,
  putPensionPlanNote,
  type PensionPlanNote,
} from '../api';
import { useDemoReadOnly } from '../hooks/useDemoReadOnly';
import { usePlanNote } from '../hooks/usePlanNote';
import { monthLabel, planNoteText } from '../utils/planNoteText';

export const PLAN_NOTE_MAX_LENGTH = 200;
/** How far ahead "look again" can be chosen. */
const MONTHS_OFFERED = 60;
// Looks like the card's links, not the app's filled buttons.
const buttonClass =
  'border-0 bg-transparent p-0 font-semibold text-blue-900 underline disabled:opacity-60';

/** This month and those after it as `YYYY-MM`, plus any month already saved. */
function monthChoices(saved: string | null | undefined, now: Date): string[] {
  const months = Array.from({ length: MONTHS_OFFERED }, (_, index) => {
    const month = new Date(now.getFullYear(), now.getMonth() + index, 1);
    return `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`;
  });
  return saved && !months.includes(saved) ? [saved, ...months] : months;
}

/** Why a save or clear was refused, in the reader's words. */
function useWriteError() {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const report = (ex: unknown) =>
    setError(
      (ex as { status?: number } | null)?.status === 423
        ? t('planStatus.note.locked')
        : t('planStatus.note.failed', {
            error: ex instanceof Error ? ex.message : String(ex),
          })
    );
  return { error, report, clear: () => setError(null) };
}

function NoteForm({
  owner,
  note,
  onSaved,
  onCancel,
}: {
  owner: string;
  note: PensionPlanNote | null;
  onSaved: (note: PensionPlanNote | null) => void;
  onCancel: () => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [text, setText] = useState(note?.text ?? '');
  const [month, setMonth] = useState(note?.look_again ?? '');
  const [busy, setBusy] = useState(false);
  const { error, report, clear } = useWriteError();
  const submit = async (event: SyntheticEvent) => {
    // Enter in the text box would otherwise submit Pension Forecast's form,
    // which the card sits inside.
    event.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    clear();
    try {
      const saved = await putPensionPlanNote(owner, {
        text: text.trim(),
        ...(month ? { look_again: month } : {}),
      });
      onSaved(saved.note);
    } catch (ex) {
      report(ex);
      setBusy(false);
    }
  };
  return (
    // A group, not a <form>: forms cannot nest inside the forecast's own.
    <div
      role="group"
      aria-label={t('planStatus.note.formLabel')}
      className="space-y-2"
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement)
          void submit(event);
      }}
    >
      <label htmlFor={`${id}-text`} className="block font-semibold">
        {t('planStatus.note.textLabel')}
      </label>
      <input
        id={`${id}-text`}
        type="text"
        autoFocus
        maxLength={PLAN_NOTE_MAX_LENGTH}
        value={text}
        onChange={(event) => setText(event.target.value)}
        className="w-full rounded border border-blue-300 bg-blue-50 px-2 py-1 text-blue-900"
      />
      <label htmlFor={`${id}-month`} className="block font-semibold">
        {t('planStatus.note.monthLabel')}
      </label>
      <select
        id={`${id}-month`}
        value={month}
        onChange={(event) => setMonth(event.target.value)}
        className="rounded border border-blue-300 bg-blue-50 px-2 py-1 text-blue-900"
      >
        <option value="">{t('planStatus.note.noMonth')}</option>
        {monthChoices(note?.look_again, new Date()).map((value) => (
          <option key={value} value={value}>
            {monthLabel(value, i18n.language)}
          </option>
        ))}
      </select>
      <p className="flex flex-wrap gap-x-4">
        <button
          type="button"
          disabled={busy || !text.trim()}
          onClick={(event) => void submit(event)}
          className={buttonClass}
        >
          {t('planStatus.note.save')}
        </button>
        <button type="button" onClick={onCancel} className={buttonClass}>
          {t('planStatus.note.cancel')}
        </button>
      </p>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

/**
 * The owner's note on the saved plan (#12191): one sentence and an optional
 * month to look again. It is only kept and shown; nothing is sent or scheduled.
 */
export default function PlanNote({ owner }: { owner: string }) {
  const { t, i18n } = useTranslation();
  const { loaded, setNote } = usePlanNote(owner);
  const { demoReadOnly, reason } = useDemoReadOnly();
  const [editingFor, setEditingFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { error, report, clear } = useWriteError();
  if (!loaded) return null;
  if (loaded.failed) return <p>{t('planStatus.note.loadFailed')}</p>;
  const { note } = loaded;
  const remove = async () => {
    setBusy(true);
    clear();
    try {
      setNote((await deletePensionPlanNote(owner)).note);
    } catch (ex) {
      report(ex);
    }
    setBusy(false);
  };
  const edit = () => {
    clear();
    setEditingFor(owner);
  };
  const disabled = demoReadOnly || busy;
  return (
    <div data-testid="plan-note" className="space-y-1">
      {editingFor === owner ? (
        <NoteForm
          owner={owner}
          note={note}
          onSaved={(next) => {
            setNote(next);
            setEditingFor(null);
          }}
          onCancel={() => setEditingFor(null)}
        />
      ) : (
        <p className="flex flex-wrap gap-x-4 gap-y-1">
          {note && <span>{planNoteText(t, note, i18n.language)}</span>}
          <button
            type="button"
            onClick={edit}
            disabled={disabled}
            title={reason()}
            className={buttonClass}
          >
            {note ? t('planStatus.note.edit') : t('planStatus.note.add')}
          </button>
          {note && (
            <button
              type="button"
              onClick={() => void remove()}
              disabled={disabled}
              title={reason()}
              className={buttonClass}
            >
              {t('planStatus.note.clear')}
            </button>
          )}
        </p>
      )}
      {error && editingFor !== owner && <p role="alert">{error}</p>}
    </div>
  );
}

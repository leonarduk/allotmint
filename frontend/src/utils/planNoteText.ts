import type { TFunction } from 'i18next';
import type { PensionPlanNote } from '../api';

// UK order in English, as the rest of the plan's dates are written.
const localeFor = (language: string) =>
  language === 'en' ? 'en-GB' : language;

/** "June 2027" for "2027-06". */
export function monthLabel(month: string, language: string): string {
  const [year, number] = month.split('-').map(Number);
  return new Date(year, number - 1, 1).toLocaleDateString(localeFor(language), {
    month: 'long',
    year: 'numeric',
  });
}

/** The saved note as one line, worded the same in plan status and summary. */
export function planNoteText(
  t: TFunction,
  note: PensionPlanNote,
  language: string
): string {
  const date = new Date(`${note.noted_on}T00:00:00`).toLocaleDateString(
    localeFor(language),
    { day: 'numeric', month: 'long', year: 'numeric' }
  );
  const noted = t('planStatus.note.noted', { date, text: note.text });
  if (!note.look_again) return noted;
  const month = monthLabel(note.look_again, language);
  return `${noted} ${t('planStatus.note.lookAgain', { month })}`;
}

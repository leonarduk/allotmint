import type { TFunction } from 'i18next';
import { ageInWholeYears } from '../../utils/age';
import { localDateISO } from '../../lib/date';

/** The earliest date of birth the server accepts. */
export const EARLIEST_DOB = '1900-01-01';

/** The highest retirement age forecast settings accept. */
const MAX_RETIREMENT_AGE = 100;

/** Whether `text` is left blank or an amount of 0 or more that can be saved. */
export const isAmountText = (text: string): boolean =>
  text === '' || (Number.isFinite(Number(text)) && Number(text) >= 0);

/** Why the entered date of birth and retirement age cannot be saved; null when they can. */
export function agesProblem(
  t: TFunction,
  dob: string,
  ageText: string,
  deathAge: number
): string | null {
  const age = ageInWholeYears(dob);
  if (dob && (age === null || dob < EARLIEST_DOB || dob > localDateISO())) {
    return t('planSetup.ages.badDob');
  }
  if (ageText === '') return null;
  const retire = Number(ageText);
  const floor = age ?? 0;
  // The forecast needs retirement before the death age; settings cap it at 100.
  const ceiling = Math.min(deathAge - 1, MAX_RETIREMENT_AGE);
  if (!Number.isInteger(retire) || retire < floor || retire > ceiling) {
    return t('planSetup.ages.badAge', { min: floor, max: ceiling });
  }
  return null;
}

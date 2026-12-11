import type { TFunction } from 'i18next';
import { ageInWholeYears } from '../../utils/age';
import { todayIso } from './dates';

/** The earliest date of birth the server accepts. */
export const EARLIEST_DOB = '1900-01-01';

/** Why the entered date of birth and retirement age cannot be saved; null when they can. */
export function agesProblem(
  t: TFunction,
  dob: string,
  ageText: string,
  deathAge: number
): string | null {
  const age = ageInWholeYears(dob);
  if (dob && (age === null || dob < EARLIEST_DOB || dob > todayIso())) {
    return t('planSetup.ages.badDob');
  }
  if (ageText === '') return null;
  const retire = Number(ageText);
  const floor = age ?? 0;
  if (!Number.isInteger(retire) || retire < floor || retire >= deathAge) {
    return t('planSetup.ages.badAge', { min: floor, max: deathAge - 1 });
  }
  return null;
}

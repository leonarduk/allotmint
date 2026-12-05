/** Shared by the forms that create and edit an account. */
import type { IsaKind } from '../types';

export const ISA_KINDS: IsaKind[] = ['stocks_and_shares', 'cash'];
export const DISPLAY_NAME_MAX_LENGTH = 60;
export const PROVIDER_NAME_MAX_LENGTH = 60;
export const FIELD_CLASS =
  'w-full rounded border border-gray-700 bg-gray-800 p-2 text-white';

/**
 * The kinds a form may offer for an account of this kind. A cash ISA may only
 * stay cash: its ledger accepts cash movements alone, so re-labelling it as
 * stocks & shares would leave transactions the kind does not allow (#11615).
 */
export function offeredIsaKinds(current: IsaKind | '' | null | undefined): IsaKind[] {
  return current === 'cash' ? ['cash'] : ISA_KINDS;
}

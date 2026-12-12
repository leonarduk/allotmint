/** Where plan status links land (#12187). */

/** The anchor on Pension Forecast's own planned-contribution field. */
export const PLANNED_CONTRIBUTION_ID = 'planned-contribution';

/** Query asking Account management to open its add-transaction form. */
export const ADD_TRANSACTION_PARAM = 'add';
export const ADD_TRANSACTION_VALUE = 'transaction';
export const ADD_TRANSACTION_QUERY = `${ADD_TRANSACTION_PARAM}=${ADD_TRANSACTION_VALUE}`;

/** `path` opened on `owner`, when one is known. */
export function ownerPath(path: string, owner?: string): string {
  return owner ? `${path}?${new URLSearchParams({ owner })}` : path;
}

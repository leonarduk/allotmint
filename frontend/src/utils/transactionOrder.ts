import type { Transaction } from "../types";

/**
 * Newest first: date descending, then later ledger position first for rows on
 * the same day. Returns a copy; rows without a date sort last.
 */
export function newestFirst(rows: Transaction[]): Transaction[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const da = a.row.date ?? "";
      const db = b.row.date ?? "";
      if (da !== db) return da < db ? 1 : -1;
      return b.index - a.index;
    })
    .map(({ row }) => row);
}

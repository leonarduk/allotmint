/** Numeric order in the given direction, with missing figures last either way. */
export function compareMissingLast(
  a: number | null | undefined,
  b: number | null | undefined,
  asc: boolean
): number {
  const aMissing = typeof a !== 'number' || !Number.isFinite(a);
  const bMissing = typeof b !== 'number' || !Number.isFinite(b);
  if (aMissing || bMissing) return Number(aMissing) - Number(bMissing);
  return asc ? a - b : b - a;
}

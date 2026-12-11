/** Today's date in the reader's time zone, as `YYYY-MM-DD`. */
export const todayIso = () => new Date().toLocaleDateString('en-CA');

/** An ISO date as the reader's locale writes it, on that calendar day. */
export function formatIsoDate(iso: string, language: string): string {
  // Built from its parts on purpose: `new Date(iso)` reads a bare date as
  // UTC midnight, which west of Greenwich shows as the day before.
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(language, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

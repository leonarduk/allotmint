/** Today's date in the reader's time zone, as `YYYY-MM-DD`. */
export const todayIso = () => new Date().toLocaleDateString('en-CA');

/** An ISO date as the reader's locale writes it, on that calendar day. */
export function formatIsoDate(iso: string, language: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(language, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

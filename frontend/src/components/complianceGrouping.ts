/** owner -> warning text -> trade dates (Maps avoid dynamic property writes). */
export type DatesByOwner = Map<string, Map<string, string[]>>;

export interface WarningGroup {
  /** The warning text, e.g. "Sold VOD.L without approval". */
  text: string;
  /** Owner ids the warning applies to, in input order. */
  owners: string[];
  /** Total occurrences across owners. */
  count: number;
  /** Latest trade date (ISO yyyy-mm-dd) known for this warning, if any. */
  latestDate: string | null;
  /** Earliest trade date known for this warning, if any. */
  earliestDate: string | null;
  /** True when every known trade for the warning is older than the cutoff. */
  historic: boolean;
}

export const APPROVAL_SUFFIX = 'without approval';

export function isApprovalWarning(text: string): boolean {
  return text.toLowerCase().includes(APPROVAL_SUFFIX);
}

/** Date cutoff (ISO) for "recent": 12 months before `now`. */
export function recentCutoff(now: Date = new Date()): string {
  const d = new Date(now.getTime());
  d.setFullYear(d.getFullYear() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Group identical warnings across owners. The backend embeds the ticker in the
 * warning text ("Sold VOD.L without approval"), so the text is the ticker+rule key. `datesByOwner[owner][text]` holds the
 * trade dates behind each warning (best effort). A warning with no known date
 * is never treated as historic, so it can't be hidden by mistake.
 */
export function groupWarnings(
  owners: string[],
  warningsByOwner: Record<string, string[]>,
  datesByOwner: DatesByOwner,
  cutoff: string
): WarningGroup[] {
  const groups = new Map<string, WarningGroup>();
  for (const owner of owners) {
    for (const text of warningsByOwner[owner] ?? []) {
      let g = groups.get(text);
      if (!g) {
        g = {
          text,
          owners: [],
          count: 0,
          latestDate: null,
          earliestDate: null,
          historic: false,
        };
        groups.set(text, g);
      }
      if (!g.owners.includes(owner)) g.owners.push(owner);
      g.count += 1;
    }
    for (const [text, dates] of (datesByOwner.get(owner) ?? [])) {
      const g = groups.get(text);
      if (!g) continue;
      for (const d of dates) {
        if (!g.latestDate || d > g.latestDate) g.latestDate = d;
        if (!g.earliestDate || d < g.earliestDate) g.earliestDate = d;
      }
    }
  }
  const list = [...groups.values()];
  for (const g of list) g.historic = !!g.latestDate && g.latestDate < cutoff;
  return list.sort((a, b) => a.text.localeCompare(b.text));
}

/** "2025" or "2024–2025"; null when no date is known. */
export function ageLabelYears(g: WarningGroup): string | null {
  if (!g.latestDate || !g.earliestDate) return null;
  const a = g.earliestDate.slice(0, 4);
  const b = g.latestDate.slice(0, 4);
  return a === b ? a : `${a}–${b}`;
}

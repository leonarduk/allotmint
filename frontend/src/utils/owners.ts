import type { OwnerSummary } from "../types";
import { loadJSON, saveJSON } from "./storage";

/** localStorage key for the owner last chosen in this browser (#12048). */
export const LAST_OWNER_KEY = "allotmint.lastOwner";

/** Remove any placeholder/system owners that should never appear in the UI. */
export function sanitizeOwners(owners: OwnerSummary[]): OwnerSummary[] {
  const blockedOwners = new Set(["demo", ".idea"]);
  const filtered = owners.filter((owner) => !blockedOwners.has(owner.owner));

  if (filtered.length > 0) {
    return filtered;
  }

  // When every owner is filtered out we still want to expose demo accounts so that
  // local/test environments retain at least one selectable owner. System-only
  // placeholders such as ``.idea`` should continue to be hidden.
  return owners.filter((owner) => owner.owner !== ".idea");
}

export function createOwnerDisplayLookup(
  owners: OwnerSummary[],
): Map<string, string> {
  const lookup = new Map<string, string>();
  owners.forEach(({ owner, full_name }) => {
    if (!owner) return;
    const display = full_name?.trim();
    lookup.set(owner, display && display.length > 0 ? display : owner);
  });
  return lookup;
}

/** An owner's full name, or their id when no name is recorded. */
export function ownerDisplayName(
  owners: OwnerSummary[],
  owner: string,
): string {
  return owners.find((o) => o.owner === owner)?.full_name?.trim() || owner;
}

export function getOwnerDisplayName(
  lookup: Map<string, string>,
  owner: string | null | undefined,
  fallback?: string,
): string {
  if (!owner) {
    return fallback ?? "—";
  }
  return lookup.get(owner) ?? fallback ?? owner;
}

/**
 * Map a logged-in user to one of the available owners by email, so the app
 * defaults to the current user's own owner rather than an arbitrary one.
 * Returns undefined when there's no auth user or no matching owner (e.g.
 * demo/local/no-auth mode); pickDefaultOwner supplies the fallback.
 */
export function findOwnerForUser(
  owners: OwnerSummary[],
  user: { email?: string | null } | null | undefined,
): OwnerSummary | undefined {
  const email = user?.email?.trim().toLowerCase();
  if (!email) return undefined;
  return owners.find((owner) => owner.email?.trim().toLowerCase() === email);
}

/**
 * Keep the owner the user picked from a list, so owner-scoped pages reopen on
 * them where nobody is signed in (#12048). Unknown ids (e.g. "all owners") and
 * children are not kept.
 */
export function rememberOwner(owners: OwnerSummary[], owner: string): void {
  if (!owners.some((o) => o.owner === owner && !o.is_child)) return;
  try {
    saveJSON(LAST_OWNER_KEY, owner);
  } catch (err) {
    console.warn("Could not remember the chosen owner", err);
  }
}

/**
 * Resolve which owner an owner-scoped page should open on (#10753):
 * an explicit `preferred` owner (route segment / `?owner=`) wins when it is
 * one of `owners`; otherwise the signed-in user's own owner; otherwise (demo/
 * no-auth mode) the adult last picked in this browser (#12048), the owner
 * marked primary, then the first adult, or owners[0] when every owner is a child.
 * Returns "" when there are no owners.
 */
export function pickDefaultOwner(
  owners: OwnerSummary[],
  user: { email?: string | null } | null | undefined,
  preferred?: string | null,
): string {
  const wanted = preferred?.trim();
  if (wanted && owners.some((o) => o.owner === wanted)) return wanted;
  const remembered = loadJSON<string | null>(LAST_OWNER_KEY, null);
  const fallback =
    owners.find((o) => o.owner === remembered && !o.is_child) ??
    owners.find((o) => o.is_primary) ??
    owners.find((o) => !o.is_child) ??
    owners[0];
  return findOwnerForUser(owners, user)?.owner ?? fallback?.owner ?? "";
}

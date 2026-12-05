/**
 * Where the glossary lives and how its URLs carry context (#11616).
 *
 * Kept out of the components so the overlay, the full page and the tests share
 * one definition of a glossary link — and so component files stay
 * component-only for fast refresh.
 */

/** Route the glossary is still served at, for deep links. */
export const GLOSSARY_PATH = "/metrics-explained";

/** Benchmark and window the glossary's live sections fall back to. */
export const DEFAULT_BENCHMARK = "VWRL.L";
export const DEFAULT_DAYS = 365;

/** Portfolio context the live sections (alpha, tracking error, drawdown) use. */
export interface GlossaryContextParams {
  owner?: string | null;
  group?: string | null;
  benchmark: string;
  days: number;
}

/** True for "/metrics-explained" and anything under it. */
export function isGlossaryPath(to: string): boolean {
  const path = to.split(/[?#]/, 1)[0];
  return path === GLOSSARY_PATH;
}

/** The entry named by a glossary URL, e.g. "/metrics-explained#rsi" -> "rsi". */
export function glossaryAnchorFromPath(to: string): string | null {
  const hashIndex = to.indexOf("#");
  if (hashIndex === -1) return null;
  return decodeURIComponent(to.slice(hashIndex + 1)) || null;
}

/** The entry id named by a URL fragment, e.g. "#max-drawdown" -> "max-drawdown". */
export function anchorFromHash(hash: string | null | undefined): string | null {
  if (!hash) return null;
  return decodeURIComponent(hash.replace(/^#/, "")) || null;
}

/**
 * Context fields actually present in a query string. Kept separate from
 * {@link glossaryContextParams} so a link can carry a partial override (e.g.
 * just the dashboard's selected range) without inventing the rest.
 */
export function glossaryContextOverrides(
  searchParams: URLSearchParams,
): Partial<GlossaryContextParams> {
  const overrides: Partial<GlossaryContextParams> = {};
  const owner = searchParams.get("owner");
  const group = searchParams.get("group");
  const benchmark = searchParams.get("benchmark");
  const daysParam = searchParams.get("days");
  const parsedDays = daysParam ? Number.parseInt(daysParam, 10) : Number.NaN;

  if (owner) overrides.owner = owner;
  if (group) overrides.group = group;
  if (benchmark) overrides.benchmark = benchmark;
  if (Number.isFinite(parsedDays)) overrides.days = parsedDays;
  return overrides;
}

/**
 * Read the glossary's portfolio context out of a query string, so the full
 * page and the overlay explain the same figures.
 */
export function glossaryContextParams(
  searchParams: URLSearchParams,
): GlossaryContextParams {
  const overrides = glossaryContextOverrides(searchParams);
  return {
    owner: overrides.owner ?? null,
    group: overrides.group ?? null,
    benchmark: overrides.benchmark ?? DEFAULT_BENCHMARK,
    days: overrides.days ?? DEFAULT_DAYS,
  };
}

/**
 * Context a glossary link carries, e.g. "/metrics-explained?days=90#max-drawdown".
 * The Performance dashboard keeps its range in local state rather than in the
 * URL, so without this the overlay would explain a different window than the
 * page underneath (#11616).
 */
export function glossaryLinkOverrides(to: string): Partial<GlossaryContextParams> {
  const queryIndex = to.indexOf("?");
  if (queryIndex === -1) return {};
  const hashIndex = to.indexOf("#", queryIndex);
  const search = to.slice(
    queryIndex + 1,
    hashIndex === -1 ? undefined : hashIndex,
  );
  return glossaryContextOverrides(new URLSearchParams(search));
}

/**
 * Owner named by the current route, e.g. "/performance/alice" -> "alice".
 *
 * The Performance dashboard keeps the owner in the path (App.tsx navigates to
 * /performance/<owner>), so the overlay reads both the path and the query: it
 * should explain the same figures the page underneath is showing.
 */
export function ownerFromPathname(pathname: string): string | null {
  const match = /^\/(?:performance|portfolio)\/([^/]+)/.exec(pathname);
  if (!match) return null;
  return decodeURIComponent(match[1]) || null;
}

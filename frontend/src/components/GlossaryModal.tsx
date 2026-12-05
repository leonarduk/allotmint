import {
  useCallback,
  useMemo,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Link,
  useInRouterContext,
  useLocation,
  useSearchParams,
} from "react-router-dom";

import { Modal } from "./Modal";
import { GlossarySurface } from "./GlossarySurface";
import {
  glossaryAnchorFromPath,
  glossaryContextParams,
  glossaryLinkOverrides,
  isGlossaryPath,
  ownerFromPathname,
  type GlossaryContextParams,
} from "../lib/glossary";
import {
  GlossaryContext,
  useGlossary,
  type GlossaryContextValue,
} from "../lib/glossaryContext";

const MODAL_HEADING_ID = "glossary-modal-heading";

/**
 * Opens the glossary as an overlay instead of navigating to it (#11616), so a
 * user looking a term up mid-task keeps the page and its state.
 *
 * Mounted once in main.tsx, gated on the same advanced-analytics flag that
 * mounts /metrics-explained, so the overlay can never expose the glossary in a
 * deployment that has it switched off.
 */
export function GlossaryProvider({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  const [request, setRequest] = useState<{
    anchor: string | null;
    overrides: Partial<GlossaryContextParams>;
  } | null>(null);
  const { pathname } = useLocation();
  // Entry the full page has been asked to show. Kept in the provider so an
  // in-page glossary link still moves the reader, instead of a hash change that
  // React Router treats as a no-op when the path is already current.
  const [pageAnchor, setPageAnchor] = useState<string | null>(null);

  const open = useCallback(
    (
      anchor?: string | null,
      overrides: Partial<GlossaryContextParams> = {},
    ) => {
      if (!enabled) return;
      // The full page already shows every entry; overlaying it would only
      // duplicate its heading and anchor ids, so move to the entry instead.
      if (isGlossaryPath(pathname)) {
        setPageAnchor(anchor ?? null);
        return;
      }
      setRequest({ anchor: anchor ?? null, overrides });
    },
    [enabled, pathname],
  );

  const close = useCallback(() => setRequest(null), []);

  const value = useMemo<GlossaryContextValue>(
    () => ({ enabled, isOpen: request !== null, open, close, pageAnchor }),
    [enabled, request, open, close, pageAnchor],
  );

  return (
    <GlossaryContext.Provider value={value}>
      {children}
      {enabled && request && (
        <GlossaryModal
          anchor={request.anchor}
          overrides={request.overrides}
          onClose={close}
        />
      )}
    </GlossaryContext.Provider>
  );
}

/**
 * Link to a glossary entry. Inside the app it renders a real anchor with the
 * /metrics-explained href — so middle-click, "open in new tab" and the
 * no-provider fallback all still work — but a plain left click opens the
 * overlay instead of navigating.
 *
 * Renders nothing when the overlay is disabled: the route goes with the same
 * flag, so a link there would be a dead end.
 */
export function GlossaryLink({
  to,
  className,
  style,
  onClick,
  role,
  children,
  ref,
}: {
  to: string;
  className?: string;
  style?: CSSProperties;
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
  role?: string;
  children: ReactNode;
  ref?: Ref<HTMLAnchorElement>;
}) {
  const glossary = useGlossary();
  const inRouterContext = useInRouterContext();
  const overridesNavigation = Boolean(glossary?.enabled) && isGlossaryPath(to);

  // Where the glossary is switched off, the route is not mounted either: render
  // nothing rather than a link to a dead end (#7476, #11616). Outside the app
  // (no provider, e.g. an isolated component test) keep the link.
  if (glossary && !glossary.enabled && isGlossaryPath(to)) return null;

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (event.defaultPrevented || !overridesNavigation) return;
    // Leave the browser's own affordances alone: a modified or non-primary
    // click should still open the full page in a new tab/window.
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    glossary?.open(glossaryAnchorFromPath(to), glossaryLinkOverrides(to));
  }

  if (!overridesNavigation && inRouterContext) {
    return (
      <Link to={to} className={className} style={style} role={role} ref={ref} onClick={handleClick}>
        {children}
      </Link>
    );
  }

  return (
    <a
      href={to}
      className={className}
      style={style}
      role={role}
      ref={ref}
      onClick={handleClick}
    >
      {children}
    </a>
  );
}

/** Same portfolio context as the page the user is on, so the figures match. */
function GlossaryModal({
  anchor,
  overrides,
  onClose,
}: {
  anchor: string | null;
  overrides: Partial<GlossaryContextParams>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const { pathname } = useLocation();
  // The page underneath may carry the portfolio in the path (/performance/alice)
  // rather than the query, and the link that opened the overlay may carry a
  // range the page keeps in state (PerformanceDashboard's "since" picker), so
  // precedence is link, then current URL, then path. A portfolio kept only in
  // another component's state, with neither a path segment nor a query, is
  // deliberately left out: the surface then says it has no context rather than
  // guessing a portfolio.
  const context = useMemo(() => {
    const fromQuery = glossaryContextParams(searchParams);
    return {
      owner: overrides.owner ?? fromQuery.owner ?? ownerFromPathname(pathname),
      group: overrides.group ?? fromQuery.group,
      benchmark: overrides.benchmark ?? fromQuery.benchmark,
      days: overrides.days ?? fromQuery.days,
    };
  }, [searchParams, pathname, overrides]);

  // z-[60]: one step above the app's other overlays, which all use z-50
  // (Modal.tsx, ReportBuilder.tsx, RightRail.tsx), so the glossary can open over
  // an instrument drawer or a drill-down. The provider also renders after Root,
  // so it paints last even where a page styles its own layers.
  return (
    <Modal
      onClose={onClose}
      labelledBy={MODAL_HEADING_ID}
      overlayClassName="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/60 p-4 sm:p-8"
      className="relative w-full max-w-4xl rounded-lg border border-slate-700 bg-slate-950 text-slate-100 shadow-2xl"
    >
      <div className="flex items-center justify-between gap-4 border-b border-slate-800 px-4 py-2">
        <span className="text-sm font-semibold">
          {t("app.glossaryLink", "Glossary")}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="min-h-9 rounded border border-slate-700 px-3 py-1 text-sm hover:bg-slate-800 focus:outline-none focus-visible:ring"
        >
          {t("common.close", "Close")}
        </button>
      </div>
      <div className="max-h-[75vh] overflow-y-auto p-4">
        <GlossarySurface
          owner={context.owner}
          group={context.group}
          benchmark={context.benchmark}
          days={context.days}
          anchor={anchor}
          headingId={MODAL_HEADING_ID}
          className="space-y-10"
        />
      </div>
    </Modal>
  );
}

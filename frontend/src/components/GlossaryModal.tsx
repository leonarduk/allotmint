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
  isGlossaryPath,
  ownerFromPathname,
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
  const [request, setRequest] = useState<{ anchor: string | null } | null>(
    null,
  );
  const { pathname } = useLocation();

  const open = useCallback(
    (anchor?: string | null) => {
      if (!enabled) return;
      // The full page already shows every entry; re-rendering it as an overlay
      // would only duplicate its heading and anchor ids.
      if (isGlossaryPath(pathname)) return;
      setRequest({ anchor: anchor ?? null });
    },
    [enabled, pathname],
  );

  const close = useCallback(() => setRequest(null), []);

  const value = useMemo<GlossaryContextValue>(
    () => ({ enabled, isOpen: request !== null, open, close }),
    [enabled, request, open, close],
  );

  return (
    <GlossaryContext.Provider value={value}>
      {children}
      {enabled && request && (
        <GlossaryModal anchor={request.anchor} onClose={close} />
      )}
    </GlossaryContext.Provider>
  );
}

/**
 * Link to a glossary entry. Inside the app it renders a real anchor with the
 * /metrics-explained href — so middle-click, "open in new tab" and the
 * no-provider fallback all still work — but a plain left click opens the
 * overlay instead of navigating.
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
    glossary?.open(glossaryAnchorFromPath(to));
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
  onClose,
}: {
  anchor: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const { pathname } = useLocation();
  // The page underneath may carry the portfolio in the path (/performance/alice)
  // rather than the query, so both are read before rendering the live sections.
  const context = useMemo(() => {
    const fromQuery = glossaryContextParams(searchParams);
    return {
      ...fromQuery,
      owner: fromQuery.owner ?? ownerFromPathname(pathname),
    };
  }, [searchParams, pathname]);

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

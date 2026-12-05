import { createContext, useContext } from "react";

import type { GlossaryContextParams } from "./glossary";

/**
 * Open state for the glossary overlay (#11616), shared between the provider in
 * GlossaryModal.tsx and the many links that open it.
 */
export interface GlossaryContextValue {
  /** False when the advanced-analytics routes (and so the glossary) are off. */
  enabled: boolean;
  /** Glossary entries are already on screen, so there is nothing to overlay. */
  isOpen: boolean;
  /** Entry the full page has been asked to jump to, by an in-page link. */
  pageAnchor: string | null;
  open: (
    anchor?: string | null,
    overrides?: Partial<GlossaryContextParams>,
  ) => void;
  close: () => void;
}

export const GlossaryContext = createContext<GlossaryContextValue | null>(null);

/**
 * The glossary's open state, or null when no provider is mounted (e.g. a
 * component test rendering a single widget) — callers then fall back to a
 * plain link.
 */
export function useGlossary(): GlossaryContextValue | null {
  return useContext(GlossaryContext);
}

import { createContext, useContext } from "react";

/**
 * Open state for the glossary overlay (#11616), shared between the provider in
 * GlossaryModal.tsx and the many links that open it.
 */
export interface GlossaryContextValue {
  /** False when the advanced-analytics routes (and so the glossary) are off. */
  enabled: boolean;
  /** Glossary entries are already on screen, so there is nothing to overlay. */
  isOpen: boolean;
  open: (anchor?: string | null) => void;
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

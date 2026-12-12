import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

/** Below Tailwind's `md`, where the form and results stack. */
export const NARROW_QUERY = '(max-width: 767px)';

// Optional calls: not every embedding browser or test DOM has matchMedia.
const subscribe = (notify: () => void) => {
  const query = window.matchMedia?.(NARROW_QUERY);
  query?.addEventListener('change', notify);
  return () => query?.removeEventListener('change', notify);
};

const isNarrow = () => window.matchMedia?.(NARROW_QUERY).matches ?? false;

export type FormSectionId =
  'you' | 'partner' | 'pensions' | 'drawdown' | 'budget';

/**
 * Which section of a form is open: all of them on a wide screen until the plan
 * is `folded`, otherwise at most one. `needs` is a section missing something the form cannot be
 * sent without; it opens if nothing else is. When the form folds during a
 * visit (the first save of a new plan), the section last typed in stays open
 * rather than closing under the cursor.
 */
export function useFormSections(
  needs: FormSectionId | null,
  folded = false
) {
  const narrow = useSyncExternalStore(subscribe, isNarrow);
  const collapsible = narrow || folded;
  const [open, setOpen] = useState<FormSectionId | null>(null);

  const lastFocused = useRef<FormSectionId | null>(null);
  const wasFolded = useRef(folded);
  useEffect(() => {
    if (folded && !wasFolded.current) {
      setOpen((current) => current ?? lastFocused.current);
    }
    wasFolded.current = folded;
  }, [folded]);

  useEffect(() => {
    // Never closes the section someone is typing in.
    if (needs) setOpen((current) => current ?? needs);
  }, [needs]);

  return {
    show: setOpen,
    section: (id: FormSectionId) => ({
      collapsible,
      open: open === id,
      onFocus: () => {
        lastFocused.current = id;
      },
      onOpen: () => setOpen(id),
      onToggle: () => setOpen((current) => (current === id ? null : id)),
    }),
  };
}

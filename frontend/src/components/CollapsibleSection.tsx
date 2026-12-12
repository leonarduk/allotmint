import { useId, useState } from "react";
import type { ReactNode } from "react";

type CollapsibleSectionProps = {
  /** Heading text; the whole heading row toggles the section. */
  title: ReactNode;
  /** Context shown after the title but outside the toggle button (so the button name stays short). */
  suffix?: ReactNode;
  /** Controls rendered beside the heading (they do not toggle the section). */
  actions?: ReactNode;
  /** Whether the section starts open. */
  defaultOpen?: boolean;
  /** Set with `onOpenChange` when the caller needs to open the section itself. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  children: ReactNode;
};

/**
 * A card whose body can be shown or hidden. The heading is a button carrying
 * `aria-expanded` and `aria-controls`, and the body is a labelled region, so
 * keyboard and screen-reader users get the same toggle as everyone else.
 */
export function CollapsibleSection(props: CollapsibleSectionProps) {
  const { title, suffix, actions, defaultOpen = true, open: controlledOpen, onOpenChange, className, children } = props;
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const open = controlledOpen ?? ownOpen;
  const toggle = () => {
    if (controlledOpen === undefined) setOwnOpen(!open);
    onOpenChange?.(!open);
  };
  const bodyId = useId();
  const headingId = useId();
  return (
    <section className={className}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-1 text-lg font-semibold text-white">
          <button
            type="button"
            id={headingId}
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={toggle}
            className="inline-flex items-center gap-2 border-0 bg-transparent p-0 text-left font-semibold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <span aria-hidden="true" className="inline-block w-3 text-sm text-gray-400">
              {open ? "▾" : "▸"}
            </span>
            {title}
          </button>
          {suffix}
        </h2>
        {actions}
      </div>
      <div id={bodyId} role="region" aria-labelledby={headingId} hidden={!open}>
        {children}
      </div>
    </section>
  );
}

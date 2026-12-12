import type { FormEvent, ReactNode } from 'react';

type Props = {
  title: string;
  /** What the section holds, shown while it is closed. */
  summary: string;
  /** False on a wide screen, where there is no header and nothing closes. */
  collapsible: boolean;
  open: boolean;
  onToggle: () => void;
  onOpen: () => void;
  /** Something inside the section took focus. */
  onFocus?: () => void;
  /** Spacing between the children, which the wrapper takes over. */
  className?: string;
  children: ReactNode;
};

const FIELDS = 'input:invalid, select:invalid, textarea:invalid';

/**
 * A part of a long form that folds to one line on a phone (#12131).
 *
 * The children stay mounted while closed, so half-typed input survives.
 * `<details>` is used because its summary still works inside a disabled
 * fieldset.
 */
export default function FormSection({
  title,
  summary,
  collapsible,
  open,
  onToggle,
  onOpen,
  onFocus,
  className,
  children,
}: Props) {
  // The browser focuses and reports only the first invalid field, so only its
  // section opens. A later one opens on the next try, once it is the first.
  const openForInvalidField = (event: FormEvent<HTMLDetailsElement>) => {
    const field = event.target as HTMLInputElement;
    if (field !== field.form?.querySelector(FIELDS)) return;
    // Set on the element too: the browser focuses before React re-renders.
    event.currentTarget.open = true;
    onOpen();
  };

  return (
    <details
      open={!collapsible || open}
      onInvalidCapture={openForInvalidField}
      onFocusCapture={onFocus}
      className={
        collapsible
          ? 'rounded-2xl border border-[var(--surface-card-border)]'
          : undefined
      }
    >
      <summary
        hidden={!collapsible}
        className="flex min-h-[56px] cursor-pointer items-center justify-between gap-3 px-4 py-2"
        onClick={(event) => {
          event.preventDefault();
          onToggle();
        }}
      >
        {/* Left empty on a wide screen, where the fields speak for themselves. */}
        {collapsible && (
          <>
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-[var(--surface-card-color)]">
                {title}
              </span>
              <span className="block text-xs text-[var(--surface-muted-color)]">
                {summary}
              </span>
            </span>
            <span aria-hidden="true">{open ? '▴' : '▾'}</span>
          </>
        )}
      </summary>
      <div className={`${className ?? ''} ${collapsible ? 'p-3' : ''}`}>
        {children}
      </div>
    </details>
  );
}

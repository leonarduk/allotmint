import type { ReactNode } from 'react';

type Props = {
  title: string;
  /** One line on what is inside, read while it is closed. */
  summary: string;
  children: ReactNode;
};

/**
 * A group of results, closed until asked for (#12186). The children stay
 * mounted, so what was opened or typed inside survives a close.
 */
export default function ResultSection({ title, summary, children }: Props) {
  return (
    <details className="group rounded-2xl border border-[var(--surface-card-border)] bg-[var(--surface-muted-bg)]">
      <summary className="flex min-h-[56px] cursor-pointer items-center justify-between gap-3 px-4 py-2">
        <span className="min-w-0">
          <span className="block text-base font-semibold text-[var(--surface-card-color)]">
            {title}
          </span>
          <span className="block text-sm text-[var(--surface-muted-color)]">
            {summary}
          </span>
        </span>
        <span aria-hidden="true" className="group-open:rotate-180">
          ▾
        </span>
      </summary>
      <div className="min-w-0 space-y-4 p-3 md:p-4">{children}</div>
    </details>
  );
}

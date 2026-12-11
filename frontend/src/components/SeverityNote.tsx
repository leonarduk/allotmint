import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Info, OctagonAlert, TriangleAlert } from 'lucide-react';

/**
 * How serious a note on the forecast is (#12126). `info` is the plan doing
 * what it was told, `check` is something to look at, and `problem` is spending
 * that is not covered. Only `problem` is red and announced as an alert.
 */
export type NoteLevel = 'info' | 'check' | 'problem';

const LEVELS = {
  info: {
    Icon: Info,
    box: 'border-blue-300 bg-blue-50 text-blue-900',
    text: 'text-blue-700',
  },
  check: {
    Icon: TriangleAlert,
    box: 'border-yellow-300 bg-yellow-50 text-yellow-900',
    text: 'text-yellow-700',
  },
  problem: {
    Icon: OctagonAlert,
    box: 'border-red-300 bg-red-50 text-red-900',
    text: 'text-red-600',
  },
};

/** A note with its level's colour, icon and name, so colour is never alone. */
export default function SeverityNote({
  level,
  inline = false,
  children,
}: {
  level: NoteLevel;
  /** Text only, for a note inside another block such as a list item. */
  inline?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { Icon, box, text } = LEVELS[level];
  const Tag = inline ? 'span' : 'p';
  return (
    <Tag
      role={level === 'problem' ? 'alert' : undefined}
      data-level={level}
      className={
        inline ? `block ${text}` : `rounded-2xl border px-4 py-3 text-sm ${box}`
      }
    >
      <Icon
        aria-hidden="true"
        className="mr-1 inline h-4 w-4 align-text-bottom"
      />
      <strong>{t(`severity.${level}`)}</strong> {children}
    </Tag>
  );
}

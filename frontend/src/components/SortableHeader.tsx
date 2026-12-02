import type { ReactNode } from 'react';
import tableStyles from '../styles/table.module.css';

/** A column header that sorts its table, usable by mouse and keyboard. */
export default function SortableHeader({
  children,
  direction,
  onSort,
  right = false,
}: {
  children: ReactNode;
  /** Null when the table is not sorted by this column. */
  direction: 'ascending' | 'descending' | null;
  onSort: () => void;
  right?: boolean;
}) {
  return (
    <th
      aria-sort={direction ?? 'none'}
      className={`${tableStyles.cell} ${tableStyles.clickable}${
        right ? ` ${tableStyles.right}` : ''
      }`}
    >
      <button
        type="button"
        onClick={onSort}
        style={{
          background: 'none',
          border: 0,
          padding: 0,
          font: 'inherit',
          color: 'inherit',
          cursor: 'pointer',
        }}
      >
        {children}
        <span aria-hidden="true">
          {direction === 'ascending' && ' ▲'}
          {direction === 'descending' && ' ▼'}
        </span>
      </button>
    </th>
  );
}

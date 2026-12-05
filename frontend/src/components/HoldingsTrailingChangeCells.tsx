// Header, body and total cells for HoldingsTable's trailing % columns (#11628).
import { useTranslation } from 'react-i18next';
import { percent } from '../lib/money';
import {
  combinedChangePct,
  type TrailingChangeColumn,
  type TrailingChangeField,
  type TrailingChanges,
} from '../lib/holdingsTrailingChanges';
import tableStyles from '../styles/table.module.css';

type Columns = { columns: readonly TrailingChangeColumn[] };
type ClassForValue = (value: number | null | undefined) => string;

export function TrailingChangeHeaders({
  columns,
  sortKey,
  asc,
  onSort,
}: Columns & {
  sortKey: string;
  asc: boolean;
  onSort: (field: TrailingChangeField) => void;
}) {
  const { t } = useTranslation();
  return columns.map(({ key, field, labelKey }) => (
    <th
      key={key}
      className={`${tableStyles.cell} ${tableStyles.right} ${tableStyles.clickable}`}
      title={t(
        field === 'trailing_1d_pct'
          ? 'holdingsTable.columns.change1dTitle'
          : 'holdingsTable.columns.changeTrailingTitle'
      )}
      onClick={() => onSort(field)}
    >
      {t(labelKey)}
      {sortKey === field ? (asc ? ' ▲' : ' ▼') : ''}
    </th>
  ));
}

export function TrailingChangeCells({
  columns,
  row,
  getClassName,
}: Columns & { row: Partial<TrailingChanges>; getClassName: ClassForValue }) {
  return columns.map(({ key, field }) => (
    <td
      key={key}
      className={`${tableStyles.cell} ${tableStyles.right} ${getClassName(row[field])}`}
    >
      {percent(row[field], 1)}
    </td>
  ));
}

export function TrailingChangeTotalCells({
  columns,
  rows,
  className,
  getClassName,
}: Columns & {
  rows: object[];
  className: string;
  getClassName?: ClassForValue;
}) {
  const weighed = rows as (Partial<TrailingChanges> & {
    market_value_gbp?: number | null;
  })[];
  return columns.map(({ key, field }) => {
    const total = combinedChangePct(weighed, (row) => row[field]);
    return (
      <td key={key} className={`${className} ${getClassName?.(total) ?? ''}`}>
        {percent(total, 1)}
      </td>
    );
  });
}

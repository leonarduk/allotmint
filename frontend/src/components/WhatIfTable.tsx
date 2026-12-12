import { useTranslation } from 'react-i18next';
import type { WhatIfLine } from '../utils/whatIfLines';

const CELL = 'border-b border-[var(--surface-card-border)] px-1 py-1 align-top';
const MONEY = `${CELL} text-right whitespace-nowrap`;

/**
 * The what-ifs as differences from the plan (#12189), shared by Pension
 * Forecast and the plan summary.
 */
export default function WhatIfTable({
  lines,
  testId,
}: {
  lines: WhatIfLine[];
  testId?: string;
}) {
  const { t } = useTranslation();
  const columns = ['colChange', 'colLasts', 'colLeft', 'colDifference'];
  return (
    <div className="overflow-x-auto">
      <table
        data-testid={testId}
        className="w-full border-collapse text-left text-xs sm:text-sm"
      >
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th
                key={column}
                scope="col"
                className={`${CELL} font-semibold ${index > 1 ? 'text-right' : ''}`}
              >
                {t(`pensionForecast.compare.${column}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.id}>
              <th scope="row" className={`${CELL} font-medium`}>
                {line.label}
              </th>
              {'note' in line ? (
                <td className={CELL} colSpan={3}>
                  {line.note}
                </td>
              ) : (
                <>
                  <td className={CELL}>{line.lasts}</td>
                  <td className={MONEY}>{line.left}</td>
                  <td className={MONEY}>{line.difference}</td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

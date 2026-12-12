export type CsvCell = string | number | null | undefined;

/**
 * Text a spreadsheet would run as a formula. Plain amounts such as "-£5.00"
 * or "+3.2%" are left alone so they still read as numbers.
 */
const LOOKS_LIKE_FORMULA = /^(?:[=@\t\r]|[+-](?![£$€\d.,]))/;

function csvCell(value: CsvCell): string {
  let text = value == null ? '' : String(value);
  if (LOOKS_LIKE_FORMULA.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

/** CSV text for a table: every cell quoted, rows ended by CRLF. */
export function buildCsv(headers: string[], rows: CsvCell[][]): string {
  const lines = [headers, ...rows].map((row) => row.map(csvCell).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

/** Log levels in rising order, as Python's logging names them. */
export const LOG_LEVELS = [
  'DEBUG',
  'INFO',
  'WARNING',
  'ERROR',
  'CRITICAL',
] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** The fields of a JSON log record that the table shows. */
export interface LogRecord {
  time: string;
  level: string;
  event: string;
  path: string;
  status: string;
  durationMs: string;
  message: string;
}

export interface LogLine {
  /** Position in the unfiltered log; a stable React key. */
  index: number;
  text: string;
  /** Parsed columns when the line is a JSON object; null for plain text. */
  record: LogRecord | null;
  /** The line's own level; traceback lines take the level of their error. */
  level: LogLevel | null;
}

// The level as each backend log format writes it: "... - ERROR - ..."
// (standard), "ERROR name message" (JSON formatter's text fallback) and
// "levelname": "ERROR" (JSON). A level word elsewhere in a message is not one.
const LEVEL_PATTERNS = [
  / - (DEBUG|INFO|WARNING|ERROR|CRITICAL) - /,
  /^(DEBUG|INFO|WARNING|ERROR|CRITICAL)\b/,
  /"level(?:name)?":\s*"(DEBUG|INFO|WARNING|ERROR|CRITICAL)"/,
];

function levelOf(text: string): LogLevel | null {
  for (const pattern of LEVEL_PATTERNS) {
    const match = pattern.exec(text);
    if (match) return match[1] as LogLevel;
  }
  return null;
}

// Traceback lines: the header, indented frames, and the exception line that
// follows the last frame.
function continuesTraceback(text: string, previous: string | null): boolean {
  if (text.startsWith('Traceback (most recent call last):')) return true;
  if (/^\s/.test(text)) return true;
  return previous !== null && /^\s/.test(previous);
}

function field(obj: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = obj[key];
    if (value !== undefined && value !== null) return String(value);
  }
  return '';
}

/** Parses a JSON object line into table columns; null for anything else. */
export function parseRecord(text: string): LogRecord | null {
  if (!text.trimStart().startsWith('{')) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj))
    return null;
  const rec = obj as Record<string, unknown>;
  const record = {
    time: field(rec, 'timestamp', 'asctime', 'time'),
    level: field(rec, 'level', 'levelname'),
    event: field(rec, 'event'),
    path: field(rec, 'path'),
    status: field(rec, 'status'),
    durationMs: field(rec, 'duration_ms'),
    message: field(rec, 'message'),
  };
  // An object with none of the known fields would render as a blank row.
  return Object.values(record).some(Boolean) ? record : null;
}

export function parseLogLines(raw: string): LogLine[] {
  let current: LogLevel | null = null;
  let previous: string | null = null;
  return raw
    .split(/\r?\n/)
    .filter((text) => text.trim() !== '')
    .map((text, index) => {
      const own = levelOf(text);
      if (own) current = own;
      else if (!continuesTraceback(text, previous)) current = null;
      previous = text;
      return { index, text, record: parseRecord(text), level: current };
    });
}

export interface LogFilter {
  query: string;
  /** Lowest level shown; null shows every line. */
  minLevel: LogLevel | null;
  /** Quick filter: slow requests, or errors (ERROR and above, failed requests). */
  quick?: 'slow' | 'errors' | null;
}

function atLeast(level: LogLevel | null, min: LogLevel | null): boolean {
  if (min === null) return true;
  if (level === null) return false;
  return LOG_LEVELS.indexOf(level) >= LOG_LEVELS.indexOf(min);
}

function matchesQuick(line: LogLine, quick: LogFilter['quick']): boolean {
  if (!quick) return true;
  if (quick === 'slow') return line.record?.event === 'http.request_slow';
  return (
    atLeast(line.level, 'ERROR') || line.record?.event === 'http.request_failed'
  );
}

export function filterLogLines(lines: LogLine[], filter: LogFilter): LogLine[] {
  const query = filter.query.trim().toLowerCase();
  return lines.filter(
    (line) =>
      atLeast(line.level, filter.minLevel) &&
      matchesQuick(line, filter.quick) &&
      (!query || line.text.toLowerCase().includes(query))
  );
}

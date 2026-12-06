/** Log levels in rising order, as Python's logging names them. */
export const LOG_LEVELS = [
  'DEBUG',
  'INFO',
  'WARNING',
  'ERROR',
  'CRITICAL',
] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface LogLine {
  text: string;
  /** The line's own level, or the one before it for traceback lines. */
  level: LogLevel | null;
}

// Matches "... - ERROR - ..." (standard format) and "ERROR ..." or
// "levelname": "ERROR" (JSON format) alike.
const LEVEL_PATTERN = /\b(DEBUG|INFO|WARNING|ERROR|CRITICAL)\b/;

export function parseLogLines(raw: string): LogLine[] {
  let current: LogLevel | null = null;
  return raw
    .split(/\r?\n/)
    .filter((text) => text.trim() !== '')
    .map((text) => {
      const match = LEVEL_PATTERN.exec(text);
      if (match) current = match[1] as LogLevel;
      return { text, level: current };
    });
}

export interface LogFilter {
  query: string;
  /** Lowest level shown; null shows every line. */
  minLevel: LogLevel | null;
}

function atLeast(level: LogLevel | null, min: LogLevel | null): boolean {
  if (min === null) return true;
  if (level === null) return false;
  return LOG_LEVELS.indexOf(level) >= LOG_LEVELS.indexOf(min);
}

export function filterLogLines(lines: LogLine[], filter: LogFilter): LogLine[] {
  const query = filter.query.trim().toLowerCase();
  return lines.filter(
    (line) =>
      atLeast(line.level, filter.minLevel) &&
      (!query || line.text.toLowerCase().includes(query))
  );
}

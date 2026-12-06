import { describe, expect, it } from 'vitest';
import { filterLogLines, parseLogLines } from '@/components/support/logLines';

const RAW = [
  '2026-12-06 10:00:00,000 - backend.app - INFO - started',
  '2026-12-06 10:00:01,000 - backend.prices - WARNING - stale price for VOD.L',
  '2026-12-06 10:00:02,000 - backend.routes - ERROR - request failed',
  'Traceback (most recent call last):',
  '  File "x.py", line 1, in <module>',
  'ValueError: bad input',
  'plain stdout with no level after the traceback',
  '',
  '{"levelname": "CRITICAL", "name": "backend.x", "message": "disk full"}',
].join('\n');

describe('log lines', () => {
  it('reads the level of standard and JSON lines, and gives tracebacks the level above them', () => {
    expect(parseLogLines(RAW).map((line) => line.level)).toEqual([
      'INFO',
      'WARNING',
      'ERROR',
      'ERROR',
      'ERROR',
      'ERROR',
      null,
      'CRITICAL',
    ]);
  });

  it('keeps lines at or above the chosen level', () => {
    const shown = filterLogLines(parseLogLines(RAW), {
      query: '',
      minLevel: 'ERROR',
    });
    expect(shown.map((line) => line.text)).toEqual([
      '2026-12-06 10:00:02,000 - backend.routes - ERROR - request failed',
      'Traceback (most recent call last):',
      '  File "x.py", line 1, in <module>',
      'ValueError: bad input',
      '{"levelname": "CRITICAL", "name": "backend.x", "message": "disk full"}',
    ]);
  });

  it('matches text without regard to case, together with the level', () => {
    const lines = parseLogLines(RAW);
    expect(
      filterLogLines(lines, { query: 'vod.l', minLevel: null }).map(
        (line) => line.level
      )
    ).toEqual(['WARNING']);
    expect(
      filterLogLines(lines, { query: 'vod.l', minLevel: 'ERROR' })
    ).toEqual([]);
  });

  it('hides lines without a level once a level is chosen', () => {
    const lines = parseLogLines('no level here\nstill none');
    expect(lines.every((line) => line.level === null)).toBe(true);
    expect(filterLogLines(lines, { query: '', minLevel: 'DEBUG' })).toEqual([]);
    expect(filterLogLines(lines, { query: '', minLevel: null })).toHaveLength(
      2
    );
  });

  it('does not take a level word in the message as the line level', () => {
    const lines = parseLogLines(
      [
        '2026-12-06 10:00:00,000 - backend.app - INFO - retrying after ERROR upstream',
        '{"levelname": "INFO", "message": "saw WARNING in config"}',
        'WARNING backend.x stale price',
        'raise ValueError("ERROR")',
      ].join('\n')
    );
    expect(lines.map((line) => line.level)).toEqual([
      'INFO',
      'INFO',
      'WARNING',
      null,
    ]);
  });
});

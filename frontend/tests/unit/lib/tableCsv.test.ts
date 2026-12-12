import { describe, expect, it } from 'vitest';
import { buildCsv } from '@/lib/tableCsv';

describe('buildCsv', () => {
  it('quotes every cell, escapes quotes and ends rows with CRLF', () => {
    expect(buildCsv(['a', 'b'], [['x,y', 'say "hi"'], [1, null]])).toBe(
      '"a","b"\r\n"x,y","say ""hi"""\r\n"1",""\r\n'
    );
  });

  it('neutralises text a spreadsheet would run as a formula', () => {
    const csv = buildCsv(['h'], [['=1+1'], ['@SUM(A1)'], ['-cmd|x'], ['+cmd']]);
    expect(csv).toBe(`"h"\r\n"'=1+1"\r\n"'@SUM(A1)"\r\n"'-cmd|x"\r\n"'+cmd"\r\n`);
  });

  it('leaves signed amounts alone', () => {
    expect(buildCsv(['h'], [['-£5.00'], ['+3.2%'], [-4]])).toBe(
      '"h"\r\n"-£5.00"\r\n"+3.2%"\r\n"-4"\r\n'
    );
  });
});

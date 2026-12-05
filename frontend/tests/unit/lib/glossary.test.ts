import { describe, it, expect } from 'vitest';

import {
  anchorFromHash,
  glossaryAnchorFromPath,
  glossaryContextOverrides,
  glossaryContextParams,
  glossaryLinkOverrides,
  isGlossaryPath,
  ownerFromPathname,
} from '@/lib/glossary';

describe('glossary URL helpers (#11616)', () => {
  it('recognises glossary links only', () => {
    expect(isGlossaryPath('/metrics-explained')).toBe(true);
    expect(isGlossaryPath('/metrics-explained#rsi')).toBe(true);
    expect(isGlossaryPath('/metrics-explained?owner=alice')).toBe(true);
    expect(isGlossaryPath('/screener')).toBe(false);
    expect(isGlossaryPath('/help?next=/metrics-explained')).toBe(false);
  });

  it('pulls the named entry out of a glossary URL', () => {
    expect(glossaryAnchorFromPath('/metrics-explained#max-drawdown')).toBe(
      'max-drawdown'
    );
    expect(glossaryAnchorFromPath('/metrics-explained')).toBeNull();
  });

  it('decodes a fragment for the entries that deep-link to it', () => {
    expect(anchorFromHash('#golden-death-cross')).toBe('golden-death-cross');
    expect(anchorFromHash('')).toBeNull();
    expect(anchorFromHash(undefined)).toBeNull();
  });

  it('takes the owner from the Performance route as well as the query', () => {
    expect(ownerFromPathname('/performance/alice')).toBe('alice');
    expect(ownerFromPathname('/portfolio/alice/positions')).toBe('alice');
    expect(ownerFromPathname('/screener')).toBeNull();
  });

  it('defaults the live sections to the standard benchmark and one-year window', () => {
    expect(glossaryContextParams(new URLSearchParams(''))).toEqual({
      owner: null,
      group: null,
      benchmark: 'VWRL.L',
      days: 365,
    });

    expect(
      glossaryContextParams(
        new URLSearchParams('owner=alice&benchmark=SPY&days=90')
      )
    ).toEqual({ owner: 'alice', group: null, benchmark: 'SPY', days: 90 });

    // A non-numeric window must not leak NaN into the API query.
    expect(glossaryContextParams(new URLSearchParams('days=soon')).days).toBe(
      365
    );
  });

  it('reads only the context fields a link actually carries', () => {
    expect(glossaryContextOverrides(new URLSearchParams(''))).toEqual({});
    expect(glossaryLinkOverrides('/metrics-explained#rsi')).toEqual({});
    expect(
      glossaryLinkOverrides('/metrics-explained?days=90#max-drawdown')
    ).toEqual({ days: 90 });
    expect(
      glossaryLinkOverrides(
        '/metrics-explained?owner=alice&group=family&days=30#rsi'
      )
    ).toEqual({ owner: 'alice', group: 'family', days: 30 });
  });
});

import { describe, it, expect } from 'vitest';
import {
  parsePeriodDays,
  performanceScope,
  performanceTabPath,
  riskPeriodDays,
} from '@/lib/performanceTabs';

const route = {
  owner: null,
  group: null,
  query: { owner: null, group: null },
  segment: undefined,
  selectedGroup: '',
};

describe('performance tab URLs (#12003)', () => {
  it('keeps each tab on its old URL', () => {
    const household = { kind: 'group', slug: 'all' } as const;
    expect(performanceTabPath('overTime', household, 365)).toBe(
      '/performance?group=all'
    );
    expect(performanceTabPath('risk', household, 365)).toBe(
      '/returns-volatility?group=all'
    );
    expect(performanceTabPath('sectors', household, 365)).toBe(
      '/instrument/all'
    );
    expect(performanceTabPath('dividends', household, 365)).toBe(
      '/dividends?group=all'
    );
  });

  it('carries the owner and a non-default period to every tab', () => {
    const owner = { kind: 'owner', owner: 'alex' } as const;
    expect(performanceTabPath('overTime', owner, 0)).toBe(
      '/performance/alex?days=0'
    );
    expect(performanceTabPath('risk', owner, 30)).toBe(
      '/returns-volatility?owner=alex&days=30'
    );
    expect(performanceTabPath('sectors', owner, 365)).toBe(
      '/instrument?owner=alex'
    );
    expect(performanceTabPath('dividends', owner, 365)).toBe(
      '/dividends?owner=alex'
    );
  });

  it('reads the scope back from each tab URL', () => {
    expect(performanceScope('risk', route)).toEqual({
      kind: 'group',
      slug: 'all',
    });
    expect(
      performanceScope('dividends', {
        ...route,
        query: { owner: 'alex', group: null },
      })
    ).toEqual({ kind: 'owner', owner: 'alex' });
    expect(
      performanceScope('sectors', { ...route, segment: 'adults' })
    ).toEqual({
      kind: 'group',
      slug: 'adults',
    });
    expect(performanceScope('sectors', route)).toBeNull();
    expect(performanceScope('overTime', route)).toBeNull();
    expect(performanceScope('overTime', { ...route, owner: 'alex' })).toEqual({
      kind: 'owner',
      owner: 'alex',
    });
  });

  it('scopes sectors to the owner before any group has been picked', () => {
    // /instrument?owner=alex on a cold load: no segment, no selected group.
    expect(
      performanceScope('sectors', {
        ...route,
        query: { owner: 'alex', group: null },
      })
    ).toEqual({ kind: 'owner', owner: 'alex' });
  });

  it('falls back to a year for an unknown period', () => {
    expect(parsePeriodDays(null)).toBe(365);
    expect(parsePeriodDays('12')).toBe(365);
    expect(parsePeriodDays('abc')).toBe(365);
    expect(parsePeriodDays('0')).toBe(0);
  });

  it('keeps the risk chart between one and ten years', () => {
    expect(riskPeriodDays(7)).toBe(365);
    expect(riskPeriodDays(365 * 3)).toBe(365 * 3);
    expect(riskPeriodDays(0)).toBe(365 * 10);
  });
});

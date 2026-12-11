import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useDismissedAccounts } from '@/hooks/useDismissedAccounts';

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('useDismissedAccounts', () => {
  it('still dismisses and restores when storage is blocked', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const blocked = () => {
      throw new Error('blocked');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);

    const { result } = renderHook(() => useDismissedAccounts());
    expect(result.current[0].size).toBe(0);

    act(() => result.current[1]('alice:isa'));
    expect(result.current[0].has('alice:isa')).toBe(true);

    act(() => result.current[1]('alice:isa'));
    expect(result.current[0].size).toBe(0);
    expect(warn).toHaveBeenCalled();
  });
});

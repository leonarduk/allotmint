import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MENU_VIEW_STORAGE_KEY,
  initMenuView,
  loadMenuView,
  saveMenuView,
  useMenuView,
} from '@/lib/menuView';

describe('menu view preference (#12077)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('starts a browser with no app data on the simple menu', () => {
    initMenuView();

    expect(localStorage.getItem(MENU_VIEW_STORAGE_KEY)).toBe('simple');
    expect(loadMenuView()).toBe('simple');
  });

  it('keeps the full menu for a browser that already holds app data', () => {
    localStorage.setItem('lang', 'en');

    initMenuView();

    expect(loadMenuView()).toBe('advanced');
  });

  it('leaves an existing choice alone', () => {
    saveMenuView('advanced');

    initMenuView();

    expect(loadMenuView()).toBe('advanced');
  });

  it('decides once: data written later does not turn a new user into an old one', () => {
    initMenuView();
    localStorage.setItem('lang', 'en');

    initMenuView();

    expect(loadMenuView()).toBe('simple');
  });

  it('lists everything when nothing is stored', () => {
    expect(loadMenuView()).toBe('advanced');
  });

  it('follows a change made in another browser tab', () => {
    saveMenuView('simple');
    const { result } = renderHook(() => useMenuView());

    act(() => {
      localStorage.setItem(MENU_VIEW_STORAGE_KEY, 'advanced');
      window.dispatchEvent(new StorageEvent('storage'));
    });

    expect(result.current).toBe('advanced');
  });

  it('keeps the choice for this page when storage refuses the write', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const setItem = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('quota');
      });

    saveMenuView('simple');

    expect(loadMenuView()).toBe('simple');
    expect(warn).toHaveBeenCalled();

    setItem.mockRestore();
    saveMenuView('advanced');
    expect(loadMenuView()).toBe('advanced');
  });

  it('lists everything when storage cannot be read', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });

    initMenuView();

    expect(loadMenuView()).toBe('advanced');
    expect(warn).toHaveBeenCalled();
  });
});

// The simple / advanced menu preference (#12077). Per browser, like the
// workspace tabs and language preferences: the menu belongs to whoever is
// looking, not to a portfolio owner's settings.
import { useSyncExternalStore } from 'react';
import type { MenuView } from '../routes/registry';

export const MENU_VIEW_STORAGE_KEY = 'allotmint.menuView';

const listeners = new Set<() => void>();
// Holds the choice for this page load when storage refuses the write.
let unsaved: MenuView | null = null;

function readStored(): MenuView | null {
  try {
    const value = window.localStorage.getItem(MENU_VIEW_STORAGE_KEY);
    return value === 'simple' || value === 'advanced' ? value : null;
  } catch (err) {
    console.warn('Could not read the menu preference', err);
    return null;
  }
}

/** With no stored choice the menu lists every page. */
export function loadMenuView(): MenuView {
  return unsaved ?? readStored() ?? 'advanced';
}

export function saveMenuView(view: MenuView): void {
  try {
    window.localStorage.setItem(MENU_VIEW_STORAGE_KEY, view);
    unsaved = null;
  } catch (err) {
    console.warn('Could not persist the menu preference', err);
    unsaved = view;
  }
  listeners.forEach((listener) => listener());
}

/**
 * Fix this browser's starting menu, once. A browser that already holds app data
 * belongs to an existing user and keeps the full menu; an empty one is new and
 * starts with the simple menu. Call before the app writes to localStorage.
 */
export function initMenuView(): void {
  try {
    if (readStored() !== null) return;
    saveMenuView(window.localStorage.length > 0 ? 'advanced' : 'simple');
  } catch (err) {
    console.warn('Could not choose a starting menu', err);
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // `storage` fires for changes made in another browser tab.
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function useMenuView(): MenuView {
  return useSyncExternalStore(subscribe, loadMenuView);
}

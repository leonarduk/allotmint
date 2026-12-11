import { renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { useRouteDocumentTitle } from '../../../src/hooks/useRouteDocumentTitle';
import type { Mode } from '../../../src/modes';

describe('useRouteDocumentTitle', () => {
  it('sets a distinct title per mode', () => {
    const { rerender } = renderHook(({ mode }) => useRouteDocumentTitle(mode), {
      initialProps: { mode: 'pension' as Mode },
      wrapper: MemoryRouter,
    });
    const first = document.title;
    expect(first).toMatch(/ - AllotMint$/);
    rerender({ mode: 'transactions' });
    expect(document.title).toMatch(/ - AllotMint$/);
    expect(document.title).not.toBe(first);
  });

  it('falls back to the app title for an unknown mode', () => {
    renderHook(() => useRouteDocumentTitle('no-such-mode' as Mode), {
      wrapper: MemoryRouter,
    });
    expect(document.title).toBe('AllotMint');
  });
});

describe('route mode labels', () => {
  it('every registry mode has an app.modes label so no route keeps the bare title', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const root = resolve(__dirname, '../../../src');
    const registry = readFileSync(resolve(root, 'routes/registry.ts'), 'utf8');
    const en = JSON.parse(readFileSync(resolve(root, 'locales/en/translation.json'), 'utf8'));
    const modes = [...registry.matchAll(/^\s+mode: '([\w-]+)'/gm)].map((m) => m[1]);
    expect(modes.length).toBeGreaterThan(20);
    expect(modes.filter((m) => !en.app.modes[m])).toEqual([]);
  });
});

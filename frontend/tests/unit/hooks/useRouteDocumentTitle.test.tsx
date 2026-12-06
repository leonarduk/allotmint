import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useRouteDocumentTitle } from '../../../src/hooks/useRouteDocumentTitle';

describe('useRouteDocumentTitle', () => {
  it('sets a distinct title per mode', () => {
    const { rerender } = renderHook(({ mode }) => useRouteDocumentTitle(mode), {
      initialProps: { mode: 'pension' },
    });
    const first = document.title;
    expect(first).toMatch(/ - AllotMint$/);
    rerender({ mode: 'transactions' });
    expect(document.title).toMatch(/ - AllotMint$/);
    expect(document.title).not.toBe(first);
  });

  it('falls back to the app title for an unknown mode', () => {
    renderHook(() => useRouteDocumentTitle('no-such-mode'));
    expect(document.title).toBe('AllotMint');
  });
});

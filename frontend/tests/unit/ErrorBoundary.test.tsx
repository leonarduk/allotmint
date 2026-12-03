import { render, screen } from '@testing-library/react';
import { lazy, Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ErrorBoundary from '@/ErrorBoundary';
import {
  CHUNK_RELOAD_KEY,
  CHUNK_RELOAD_WINDOW_MS,
  isChunkLoadError,
  reloadForChunkError,
} from '@/utils/chunkReload';

const chunkError = () =>
  new TypeError(
    'Failed to fetch dynamically imported module: http://localhost/assets/Help-old.js'
  );

describe('chunk load recovery (#11554)', () => {
  const reload = vi.fn();
  const originalLocation = window.location;

  beforeEach(() => {
    window.sessionStorage.clear();
    reload.mockReset();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, reload },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
    vi.restoreAllMocks();
  });

  it('reloads when a lazy page chunk cannot be fetched', async () => {
    const Page = lazy(() => Promise.reject(chunkError()));
    render(
      <ErrorBoundary>
        <Suspense fallback={null}>
          <Page />
        </Suspense>
      </ErrorBoundary>
    );

    expect(await screen.findByText('Failed to load page')).toBeInTheDocument();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload for an ordinary render error', () => {
    const Broken = (): never => {
      throw new Error('boom');
    };
    render(
      <ErrorBoundary>
        <Broken />
      </ErrorBoundary>
    );

    expect(screen.getByText('Failed to load page')).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not loop, but retries once the window has passed', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    expect(reloadForChunkError(chunkError())).toBe(true);
    expect(reloadForChunkError(chunkError())).toBe(false);

    now.mockReturnValue(1_000_000 + CHUNK_RELOAD_WINDOW_MS);
    expect(reloadForChunkError(chunkError())).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(window.sessionStorage.getItem(CHUNK_RELOAD_KEY)).toBe(
      String(1_000_000 + CHUNK_RELOAD_WINDOW_MS)
    );
  });

  it('does not reload when storage is unavailable', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new Error('blocked');
    });

    expect(reloadForChunkError(chunkError())).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it.each([
    'error loading dynamically imported module: /assets/a.js',
    'Importing a module script failed.',
    'Unable to preload CSS for /assets/a.css',
  ])('recognises "%s"', (message) => {
    expect(isChunkLoadError(new Error(message))).toBe(true);
  });

  it.each([
    'Importing a module script failed.',
    { message: 'Importing a module script failed.' },
  ])('ignores a thrown value that is not an Error: %o', (thrown) => {
    expect(isChunkLoadError(thrown)).toBe(false);
  });
});

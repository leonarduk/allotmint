/* Recovery for tabs left open across a rebuild or redeploy (#11554): the lazy
 * chunk names they hold no longer exist, and the host answers them with
 * index.html, so the dynamic import fails until the page is reloaded.
 */
export const CHUNK_RELOAD_KEY = 'allotmint.chunkReloadAt';

// A second failure inside this window means reloading did not help (chunk
// really missing, or offline), so the error is shown instead of looping.
export const CHUNK_RELOAD_WINDOW_MS = 60_000;

// Chromium, Firefox, WebKit and Vite's CSS preload wording respectively.
const CHUNK_LOAD_ERROR =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|unable to preload css/i;

export function isChunkLoadError(error: unknown): boolean {
  return error instanceof Error && CHUNK_LOAD_ERROR.test(error.message);
}

/** Reloads the page for a chunk load error; returns whether it did. */
export function reloadForChunkError(
  error: unknown,
  reload: () => void = () => window.location.reload()
): boolean {
  if (!isChunkLoadError(error)) return false;
  try {
    const last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY));
    if (last && Date.now() - last < CHUNK_RELOAD_WINDOW_MS) return false;
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch (storageError) {
    // Without storage a loop cannot be detected, so do not reload at all.
    console.warn('Skipping reload after chunk load failure', storageError);
    return false;
  }
  reload();
  return true;
}

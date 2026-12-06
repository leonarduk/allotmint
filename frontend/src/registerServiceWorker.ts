// Registers public/sw.js, the app-shell service worker that makes the
// deployed frontend an installable PWA (#11023). Production builds only:
// in dev the worker would serve stale Vite modules across hot reloads.
export const SERVICE_WORKER_URL = '/sw.js';

// Chromium reports a blocked or failed script fetch as a TypeError whose
// message is "...An unknown error occurred when fetching the script." This is
// what embedded browsers (e.g. the Claude desktop in-app pane) produce even
// when /sw.js itself returns 200 (#11700); it says nothing about the worker.
const SCRIPT_FETCH_FAILURE = /error occurred when fetching the script/i;

export function reportRegistrationFailure(err: unknown): void {
  if (err instanceof TypeError && SCRIPT_FETCH_FAILURE.test(err.message)) {
    console.warn(
      'Service worker not registered: the browser could not fetch /sw.js ' +
        '(often an embedded browser that blocks service workers). ' +
        'Offline support is unavailable in this session.',
      err
    );
    return;
  }
  console.error('Service worker registration failed:', err);
}

export function registerServiceWorker(
  isProd: boolean = import.meta.env.PROD
): void {
  if (!isProd || !('serviceWorker' in navigator)) return;
  window.addEventListener(
    'load',
    () => {
      navigator.serviceWorker
        .register(SERVICE_WORKER_URL)
        .catch(reportRegistrationFailure);
    },
    { once: true }
  );
}

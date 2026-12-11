// React 19 checks this flag before allowing React Testing Library's act()
// wrapper to flush updates without noisy environment warnings.
// Must be set early in setup to ensure React and testing-library are configured correctly.
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import '@testing-library/jest-dom/vitest';
// Initialize i18n for components using react-i18next
import './i18n';
// Add accessibility matchers for Vitest using jest-axe's matcher
import { expect, vi } from 'vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { clearFetchCache } from './utils/fetchCache';
import { toHaveNoViolations } from 'jest-axe';
expect.extend(toHaveNoViolations);

// Network guard (#11512): unit tests must never reach a real server. The API
// base defaults to a developer's local backend, so passing requests through made
// results depend on what was listening there. Any fetch a test has not mocked
// rejects here, as a TypeError like a real connection failure. The one exception
// is the runtime config asset, which Vitest does not serve: it answers 404.
const requestUrl = (input: RequestInfo | URL) => {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;

  return input.url;
};

const isRuntimeConfigRequest = (url: string) => url.endsWith('/config.json');

globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = requestUrl(input);
  if (isRuntimeConfigRequest(url)) {
    return Promise.resolve(new Response(null, { status: 404 }));
  }

  // Not `instanceof Request`: the patched constructor below breaks that check.
  const inputMethod = typeof input === 'object' && 'method' in input ? input.method : 'GET';
  const method = init?.method ?? inputMethod;
  return Promise.reject(
    new TypeError(`Unmocked network request in a unit test: ${method} ${url}. Mock fetch or the API call.`),
  );
}) as typeof fetch;

// A stable mock function reference matters here: real React Router's
// useNavigate() is referentially stable across renders, and code correctly
// relies on that (e.g. a useCallback/useEffect dependency array that
// includes navigate). Returning a fresh vi.fn() on every call breaks that
// contract and can turn an otherwise-correct effect into an infinite
// render loop that only shows up under test. See #4810.
const { mockNavigate } = vi.hoisted(() => ({ mockNavigate: vi.fn() }));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

// Fix AbortSignal compatibility for React Router data-router tests.
// JSDOM overrides global.AbortController, but Node's undici (used by native Request)
// validates signals against its own AbortSignal class. When createClientSideRequest
// constructs new Request(url, { signal: jsDomSignal }), undici rejects it.
// We patch Request to retry without the signal on that specific TypeError.
if (typeof globalThis.Request !== 'undefined') {
  const _OriginalRequest = globalThis.Request as typeof Request;
  (globalThis as Record<string, unknown>).Request = function PatchedRequest(
    input: RequestInfo | URL,
    init?: RequestInit,
  ) {
    try {
      return new _OriginalRequest(input, init);
    } catch (e) {
      if (init?.signal && e instanceof TypeError) {
        const { signal: _s, ...rest } = init;
        return new _OriginalRequest(input, rest);
      }
      throw e;
    }
  };
}

// Ensure React Testing Library cleans up between tests to avoid cross-test DOM leakage
afterEach(() => cleanup());

// `useFetch`'s result cache is module state, so without this a test's mocked
// API response answers the next test's render from cache and no request is
// made at all -- the mock looks ignored and the assertions see the previous
// fixture. Must run for every suite, not just the ones that opt into caching.
afterEach(() => clearFetchCache());

// The watchlist store pins each tab's chosen list in sessionStorage; clear it
// so one test's choice doesn't override the next test's stored lists.
afterEach(() => sessionStorage.clear());
// The owner picked in one test must not become the next test's default (#12048).
afterEach(() => localStorage.removeItem('allotmint.lastOwner'));

// Polyfill matchMedia
if (!('matchMedia' in window)) {
  Object.defineProperty(window, 'matchMedia', {
    value: (query: string) => ({
      matches: false,
      media: query,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
    writable: true,
  });
}

// Polyfill ResizeObserver
if (typeof window.ResizeObserver === 'undefined') {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as any;
}

// Basic IntersectionObserver stub for components relying on visibility detection
if (typeof window.IntersectionObserver === 'undefined') {
  class MockIntersectionObserver {
    private readonly callback: IntersectionObserverCallback;

    constructor(callback: IntersectionObserverCallback) {
      this.callback = callback;
    }

    observe(target: Element) {
      this.callback(
        [
          {
            isIntersecting: true,
            intersectionRatio: 1,
            target,
            time: 0,
            boundingClientRect: target.getBoundingClientRect(),
            intersectionRect: target.getBoundingClientRect(),
            rootBounds: null,
          } as IntersectionObserverEntry,
        ],
        this as unknown as IntersectionObserver,
      );
    }

    unobserve() {}

    disconnect() {}

    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }

  (window as any).IntersectionObserver = MockIntersectionObserver;
}

// Provide non-zero element sizes so chart libraries (e.g., Recharts) can render
// and tests relying on layout don't fail due to 0x0 containers in JSDOM.
const defineSize = (prop: 'offsetWidth' | 'offsetHeight', value: number) => {
  Object.defineProperty(HTMLElement.prototype, prop, {
    configurable: true,
    get() {
      // If an explicit inline style is set, try to parse it; otherwise return default
      const styleVal = (this as HTMLElement).style && (this as HTMLElement).style[prop === 'offsetWidth' ? 'width' : 'height'];
      if (styleVal) {
        const n = parseInt(styleVal.toString(), 10);
        if (!Number.isNaN(n)) return n;
      }
      return value;
    },
  });
};

defineSize('offsetWidth', 800);
defineSize('offsetHeight', 600);

// JSDOM provides getBoundingClientRect, but it always reports zero-sized
// boxes because there is no layout engine. Keep default geometry for most
// elements, but give Recharts ResponsiveContainer nodes deterministic boxes so
// chart tests avoid transient 0x0 resize states without affecting virtualized
// table measurements.
const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
  if (!this.classList.contains('recharts-responsive-container')) {
    return originalGetBoundingClientRect.call(this);
  }

  const width = this.offsetWidth;
  const height = this.offsetHeight;
  return {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: width,
    bottom: height,
    width,
    height,
    toJSON() {},
  } as DOMRect;
};

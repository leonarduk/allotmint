import { useEffect, useState } from "react";

import { getProviders } from "../api";
import type { Provider } from "../types";

const CHANGED_EVENT = "allotmint:providers-changed";
// Shared while in flight, so a page of accounts asks for the list once.
let pending: Promise<Provider[]> | null = null;

function loadProviders(): Promise<Provider[]> {
  if (!pending) {
    const request: Promise<Provider[]> = (async () => (await getProviders()).providers)().finally(() => {
      if (pending === request) pending = null;
    });
    pending = request;
  }
  return pending;
}

/** Tell every mounted `useProviders` that the list was written to. */
export function notifyProvidersChanged(): void {
  pending = null;
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

export type ProviderList = { providers: Provider[]; failed: boolean };

/** The shared provider list (#11643). Pass `enabled: false` to skip the request. */
export function useProviders(enabled = true): ProviderList {
  const [list, setList] = useState<ProviderList>({ providers: [], failed: false });

  useEffect(() => {
    if (!enabled) return undefined;
    let latest = 0;
    const refresh = () => {
      const mine = ++latest;
      loadProviders().then(
        (providers) => {
          if (mine === latest) setList({ providers, failed: false });
        },
        (error) => {
          console.error("Failed to load account providers", error);
          if (mine === latest) setList((current) => ({ ...current, failed: true }));
        },
      );
    };
    refresh();
    window.addEventListener(CHANGED_EVENT, refresh);
    return () => {
      latest = -1;
      window.removeEventListener(CHANGED_EVENT, refresh);
    };
  }, [enabled]);

  return list;
}

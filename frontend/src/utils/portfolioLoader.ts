import { getPortfolio } from '../api';
import { fetchCacheEpoch } from './fetchCache';

export type PortfolioLoader = typeof getPortfolio;

/**
 * One portfolio request per owner for as long as the loader lives (#12122).
 * A view creates one and passes it to everything that reads portfolios, so
 * they share the answer; the next view makes a new one, so nothing outlives
 * the visit or the signed-in user. A failed request is not kept, and a price
 * refresh or sign-in change (which clears the fetch cache) drops them all.
 */
export function createPortfolioLoader(): PortfolioLoader {
  const loaded = new Map<string, ReturnType<PortfolioLoader>>();
  let epoch = fetchCacheEpoch();
  return (owner, opts) => {
    if (opts?.asOf) return getPortfolio(owner, opts);
    if (epoch !== fetchCacheEpoch()) {
      epoch = fetchCacheEpoch();
      loaded.clear();
    }
    let request = loaded.get(owner);
    if (!request) {
      request = getPortfolio(owner);
      loaded.set(owner, request);
      request.catch(() => loaded.delete(owner));
    }
    return request;
  };
}

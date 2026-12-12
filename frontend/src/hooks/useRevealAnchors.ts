import { useEffect } from 'react';
import { openDetailsAround, revealAnchor } from '../utils/openDetails';

/**
 * Lets links within a page reach targets inside closed sections (#12186).
 * Something drawn after the page has to reveal itself when it arrives.
 */
export function useRevealAnchors(): void {
  useEffect(() => {
    // Before the browser follows the link, so there is something to scroll to.
    // A repeat click on the same link changes no hash, so hashchange is not
    // enough on its own.
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element).closest?.('a');
      if (link?.hash) {
        openDetailsAround(document.getElementById(link.hash.slice(1)));
      }
    };
    const onHashChange = () => revealAnchor(window.location.hash);
    document.addEventListener('click', onClick, true);
    window.addEventListener('hashchange', onHashChange);
    onHashChange();
    return () => {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('hashchange', onHashChange);
    };
  }, []);
}

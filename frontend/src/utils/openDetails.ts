/** Opens every closed `<details>` around `target`, so it can be seen. */
export function openDetailsAround(target: Element | null): void {
  let section = target?.closest('details');
  while (section) {
    if (!section.open) {
      // A section React controls (the form's) hears of it through its summary.
      section.querySelector<HTMLElement>(':scope > summary')?.click();
      section.open = true;
    }
    section = section.parentElement?.closest('details');
  }
}

/** Opens and scrolls to the element a `#fragment` names, if it is here yet. */
export function revealAnchor(hash: string): void {
  const target = hash ? document.getElementById(hash.slice(1)) : null;
  if (!target) return;
  openDetailsAround(target);
  target.scrollIntoView?.();
}

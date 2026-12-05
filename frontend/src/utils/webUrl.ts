/** `url` when it is a plain `http`/`https` address, so it is safe to use as a link. */
export function webUrl(url: string | null | undefined): string | null {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  try {
    return new URL(url).hostname ? url : null;
  } catch {
    return null; // not a URL at all: shown as text instead
  }
}

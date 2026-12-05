/** `url` when it is a plain `http`/`https` address, so it is safe to use as a link. */
export function webUrl(url: string | null | undefined): string | null {
  // A backslash reads as "/" to a browser, which would move the host.
  if (!url || !/^https?:\/\//i.test(url) || url.includes("\\")) return null;
  try {
    const { hostname, username, password } = new URL(url);
    return hostname && !username && !password ? url : null;
  } catch {
    return null; // not a URL at all: shown as text instead
  }
}

import type { Provider } from "../types";
import { webUrl } from "../utils/webUrl";

/** A provider's name, linking to its website when it has one. */
export function ProviderName({ provider }: { provider: Provider }) {
  const url = webUrl(provider.url);
  if (!url) return <span>{provider.name}</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="underline">
      {provider.name}
    </a>
  );
}

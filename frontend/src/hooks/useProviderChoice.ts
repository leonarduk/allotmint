import { useState } from "react";

import type { Provider } from "../types";

/** The select value standing for "type a new name"; no provider id contains a space. */
export const NEW_PROVIDER = "new provider";

export type ProviderChoice = {
  selected: string;
  newName: string;
  select: (value: string) => void;
  typeName: (value: string) => void;
  /** The provider name to send: blank for none. */
  name: string;
  changed: boolean;
};

/** An account form's provider: one from the list, a new one typed in, or none. */
export function useProviderChoice(providers: Provider[], initialId?: string | null): ProviderChoice {
  const [selected, select] = useState(initialId ?? "");
  const [newName, typeName] = useState("");
  const isNew = selected === NEW_PROVIDER;
  const name = isNew ? newName.trim() : (providers.find((entry) => entry.id === selected)?.name ?? "");
  // A new name still blank, or an id the list does not hold, is nothing to send.
  const changed = selected !== (initialId ?? "") && (selected === "" || name !== "");
  return { selected, newName, select, typeName, name, changed };
}

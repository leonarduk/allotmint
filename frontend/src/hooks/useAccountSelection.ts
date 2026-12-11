import { useCallback, useEffect, useRef } from "react";
import { useLocation, useSearchParams } from "react-router-dom";

import { readRouteScopeQuery } from "../routes/registry";
import type { Account, OwnerSummary } from "../types";
import { useDefaultOwner } from "./useDefaultOwner";

export type UnknownSelection = { kind: "owner" | "account"; value: string };

// Ids are compared ignoring case: a ledger write upper-cases `account_type`,
// and a typed URL should not depend on it either.
const findId = (ids: string[], wanted: string | null) =>
  ids.find((id) => id.toLowerCase() === wanted?.toLowerCase()) ?? null;

/** The household user named by `?owner=`, else the default owner. */
export function useOwnerSelection(owners: OwnerSummary[]) {
  const location = useLocation();
  const [, setSearchParams] = useSearchParams();
  const query = readRouteScopeQuery(location.search);
  const match = findId(owners.map((entry) => entry.owner), query.owner);
  const defaultOwner = useDefaultOwner(owners);
  const owner = match ?? defaultOwner;

  const select = useCallback(
    (nextOwner: string, nextAccount?: string | null) => {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (nextOwner) next.set("owner", nextOwner);
          else next.delete("owner");
          if (nextOwner && nextAccount) next.set("account", nextAccount);
          else next.delete("account");
          return next;
        },
        // Picking from a list on one page is not a step to go Back through.
        { replace: true },
      );
    },
    [setSearchParams],
  );

  return {
    owner,
    query,
    unknownOwner: owners.length > 0 && query.owner && !match ? query.owner : null,
    // An account id only means something for the user it was linked with: it
    // is never applied to a fallback user, who may have one of the same id.
    wantedAccount: !query.owner || match ? query.account : null,
    select,
  };
}

/**
 * The account named by `?account=` among the selected user's `accounts` (null
 * until they are known), else the first one. Keeps the URL saying what is shown
 * and reports a value that matched nothing.
 */
export function useAccountSelection(
  selection: ReturnType<typeof useOwnerSelection>,
  accounts: Account[] | null,
  onUnknown: (unknown: UnknownSelection) => void,
): string {
  const { owner, query, unknownOwner, wantedAccount, select } = selection;
  const match = findId(accounts?.map((entry) => entry.account_type) ?? [], wantedAccount);
  // A closed account is shown when linked to, but never picked by default.
  const accountName = match ?? accounts?.find((entry) => !entry.closed_date)?.account_type ?? "";
  // What has been on screen: a user or account that was there and has since been
  // removed is not a bad link, so it is replaced without a message.
  const seen = useRef(new Set<string>());

  useEffect(() => {
    if (!owner) return;
    const key = (...parts: string[]) => parts.join(":").toLowerCase();
    if (unknownOwner) {
      if (!seen.current.has(key(unknownOwner))) onUnknown({ kind: "owner", value: unknownOwner });
    } else if (accounts && wantedAccount && !match && !seen.current.has(key(owner, wantedAccount))) {
      onUnknown({ kind: "account", value: wantedAccount });
    }
    seen.current.add(key(owner));
    if (accounts) seen.current.add(key(owner, accountName));
    const nextAccount = accounts ? accountName : wantedAccount;
    if (query.owner !== owner || (query.account || null) !== (nextAccount || null)) {
      select(owner, nextAccount);
    }
  }, [owner, unknownOwner, wantedAccount, accounts, match, accountName, query.owner, query.account, select, onUnknown]);

  return accountName;
}

import { useMemo, useState } from "react";
import { compareMissingLast } from "../lib/compareMissingLast";

export function useSortableTable<T>(
  rows: T[] = [],
  initialSortKey: keyof T,
  initialAsc = true,
  // Keys whose missing values sort last in both directions instead of as zero.
  missingLastKeys?: ReadonlySet<keyof T>,
) {
  const [sortKey, setSortKey] = useState<keyof T>(initialSortKey);
  const [asc, setAsc] = useState(initialAsc);

  function handleSort(key: keyof T) {
    if (sortKey === key) {
      setAsc(!asc);
    } else {
      setSortKey(key);
      setAsc(true);
    }
  }

  const sorted = useMemo(() => {
    const safeRows = Array.isArray(rows) ? rows : [];
    return [...safeRows].sort((a, b) => {
      const va = a[sortKey];
      const vb = b[sortKey];
      if (missingLastKeys?.has(sortKey)) {
        return compareMissingLast(va as number | null, vb as number | null, asc);
      }
      if (typeof va === "string" && typeof vb === "string") {
        return asc ? va.localeCompare(vb) : vb.localeCompare(va);
      }
      const na = (va as number) ?? 0;
      const nb = (vb as number) ?? 0;
      return asc ? na - nb : nb - na;
    });
  }, [rows, sortKey, asc, missingLastKeys]);

  return { sorted, sortKey, asc, handleSort };
}

import { useMemo } from "react";
import { useLocation, useSearchParams } from "react-router-dom";

import { GlossarySurface } from "../components/GlossarySurface";
import { anchorFromHash, glossaryContextParams } from "../lib/glossary";

/**
 * Full-page glossary at /metrics-explained.
 *
 * The in-app glossary opens as a modal over the current page (#11616), so this
 * route now exists as the deep-link fallback: bookmarks, external links and
 * `/metrics-explained#<anchor>` all still resolve to a working glossary.
 */
export default function MetricsExplanation() {
  const [searchParams] = useSearchParams();
  const { hash } = useLocation();
  const { owner, group, benchmark, days } =
    glossaryContextParams(searchParams);

  const backTarget = useMemo(() => {
    if (group) return `/?group=${encodeURIComponent(group)}`;
    if (owner) return `/portfolio/${encodeURIComponent(owner)}`;
    return "/";
  }, [group, owner]);

  return (
    <main className="container mx-auto max-w-5xl p-4">
      <GlossarySurface
        owner={owner}
        group={group}
        benchmark={benchmark}
        days={days}
        anchor={anchorFromHash(hash)}
        backTo={backTarget}
        className="space-y-10"
      />
    </main>
  );
}
